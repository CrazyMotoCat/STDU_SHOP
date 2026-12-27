BEGIN;

-- R1-018 FROZEN 1.0.0, isolated foundation B. The reader/enum-only
-- compatibility floor must be established before registering these rows or
-- admitting new writers. This migration registers no grants or content.

CREATE FUNCTION public.content_exact_keys(value jsonb, expected text[])
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
DECLARE actual text[];
BEGIN
  IF jsonb_typeof(value) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  SELECT COALESCE(array_agg(k ORDER BY k COLLATE "C"), ARRAY[]::text[])
    INTO actual FROM jsonb_object_keys(value) AS x(k);
  RETURN actual = ARRAY(SELECT k FROM unnest(expected) AS x(k) ORDER BY k COLLATE "C");
END;
$$;

CREATE FUNCTION public.content_json_int(value jsonb, lower_bound integer, upper_bound integer)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
DECLARE n numeric;
BEGIN
  IF jsonb_typeof(value) IS DISTINCT FROM 'number' THEN RETURN false; END IF;
  n := (value #>> '{}')::numeric;
  RETURN n = trunc(n) AND n BETWEEN lower_bound AND upper_bound;
END;
$$;

CREATE FUNCTION public.content_json_text(value jsonb, max_chars integer, nonblank boolean)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
DECLARE t text;
DECLARE whitespace text := chr(9)||chr(10)||chr(11)||chr(12)||chr(13)||chr(32)||chr(133)||chr(160)||chr(5760)
  ||chr(8192)||chr(8193)||chr(8194)||chr(8195)||chr(8196)||chr(8197)||chr(8198)||chr(8199)||chr(8200)||chr(8201)||chr(8202)
  ||chr(8232)||chr(8233)||chr(8239)||chr(8287)||chr(12288)||chr(65279);
DECLARE normalized_space text;
BEGIN
  IF jsonb_typeof(value) IS DISTINCT FROM 'string' THEN RETURN false; END IF;
  t := value #>> '{}';
  -- PostgreSQL UTF-8 cannot store U+0000/unpaired surrogates. Exact ASCII
  -- control predicate avoids rejecting C1 code points under locale collation.
  IF char_length(t)>max_chars OR (nonblank AND translate(t,whitespace,'')='')
     OR strpos(t,'<')>0 OR strpos(t,'>')>0
     OR EXISTS(SELECT 1 FROM generate_series(1,char_length(t)) x(i)
       WHERE ascii(substr(t,i,1)) IN (1,2,3,4,5,6,7,8,11,12,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,127))
     THEN RETURN false; END IF;
  -- Same plain-text restrictions as OD-018-01: no automatic URL or markup.
  normalized_space := translate(t,whitespace,repeat(' ',char_length(whitespace)));
  RETURN lower(t COLLATE "C") !~ '(https?|ftp|file|data|javascript|mailto|tel):|//|!\['
    AND normalized_space !~ '\] *(\(|\[)'
    AND NOT EXISTS(SELECT 1 FROM regexp_split_to_table(t,'['||chr(10)||chr(13)||chr(8232)||chr(8233)||']') x(line)
      WHERE x.line ~ ('^['||chr(9)||' ]*\[[^]]+\]:'));
END;
$$;

CREATE FUNCTION public.content_text_list(value jsonb, max_items integer, max_chars integer)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
BEGIN
  IF jsonb_typeof(value) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  RETURN jsonb_array_length(value) <= max_items
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(value) e(item)
                    WHERE NOT public.content_json_text(e.item,max_chars,true));
END;
$$;

CREATE FUNCTION public.content_ref_valid(value text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT COALESCE(value COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$',false);
$$;

CREATE FUNCTION public.content_payload_shape_valid(payload jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
DECLARE
  kind text;
  mode text;
  expected text[] := ARRAY['kind','title','description','sortOrder','seoTitle','seoDescription'];
  item jsonb;
  reference jsonb;
BEGIN
  IF jsonb_typeof(payload) IS DISTINCT FROM 'object' OR octet_length(payload::text)>65536 THEN RETURN false; END IF;
  kind := payload->>'kind';
  IF kind IN ('SERVICE','PANEL') THEN
    expected := expected || ARRAY['inputs','items','options','documents'];
    IF NOT public.content_text_list(payload->'inputs',12,300)
       OR NOT public.content_text_list(payload->'options',12,300)
       OR NOT public.content_text_list(payload->'documents',12,300)
       OR jsonb_typeof(payload->'items') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
    IF jsonb_array_length(payload->'items') > 16 THEN RETURN false; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(payload->'items') LOOP
      IF NOT public.content_exact_keys(item,ARRAY['title','description'])
         OR NOT public.content_json_text(item->'title',160,true)
         OR NOT public.content_json_text(item->'description',1000,true) THEN RETURN false; END IF;
    END LOOP;
    IF kind='SERVICE' THEN
      expected := expected || ARRAY['overviewIntro','overviewBullets'];
      IF NOT public.content_json_text(payload->'overviewIntro',500,false)
         OR NOT public.content_text_list(payload->'overviewBullets',12,300) THEN RETURN false; END IF;
    ELSE
      expected := expected || ARRAY['panelMode','bom'];
      mode := payload->>'panelMode';
      IF mode IS NULL OR mode NOT IN ('DIRECTION','STANDARD') OR jsonb_typeof(payload->'bom') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
      IF jsonb_array_length(payload->'bom') > (CASE WHEN mode='DIRECTION' THEN 0 ELSE 100 END) THEN RETURN false; END IF;
      FOR item IN SELECT value FROM jsonb_array_elements(payload->'bom') LOOP
        IF NOT public.content_exact_keys(item,ARRAY['name','quantity','unit','reference'])
           OR NOT public.content_json_text(item->'name',160,true)
           OR NOT public.content_json_text(item->'unit',40,true)
           OR jsonb_typeof(item->'quantity') IS DISTINCT FROM 'string'
           OR NOT COALESCE((item->>'quantity') COLLATE "C" ~ '^(?:[1-9][0-9]{0,8}(?:\.[0-9]{0,5}[1-9])?|0\.[0-9]{0,5}[1-9])$',false) THEN RETURN false; END IF;
        reference := item->'reference';
        IF reference->>'kind'='PART_NUMBER' THEN
          IF NOT public.content_exact_keys(reference,ARRAY['kind','partNumber'])
             OR NOT public.content_json_text(reference->'partNumber',160,true) THEN RETURN false; END IF;
        ELSIF reference->>'kind'='PRODUCT' THEN
          IF NOT public.content_exact_keys(reference,ARRAY['kind','productSlug'])
             OR NOT public.content_json_text(reference->'productSlug',160,true)
             OR NOT COALESCE((reference->>'productSlug') COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$',false) THEN RETURN false; END IF;
        ELSE RETURN false;
        END IF;
      END LOOP;
    END IF;
  ELSIF kind='ARTICLE' THEN
    expected := expected || ARRAY['introduction','explanation','conclusions','recommendations'];
    IF NOT public.content_json_text(payload->'introduction',2000,false)
       OR NOT public.content_json_text(payload->'explanation',6000,false)
       OR NOT public.content_json_text(payload->'conclusions',2000,false)
       OR NOT public.content_text_list(payload->'recommendations',12,500) THEN RETURN false; END IF;
  ELSIF kind='CASE' THEN
    expected := expected || ARRAY['objectDescription','task','workPerformed','result'];
    IF NOT public.content_json_text(payload->'objectDescription',2000,false)
       OR NOT public.content_json_text(payload->'task',2000,false)
       OR NOT public.content_json_text(payload->'workPerformed',6000,false)
       OR NOT public.content_json_text(payload->'result',2000,false) THEN RETURN false; END IF;
  ELSE RETURN false;
  END IF;
  RETURN public.content_exact_keys(payload,expected)
    AND jsonb_typeof(payload->'kind')='string'
    AND public.content_json_text(payload->'title',160,false)
    AND public.content_json_text(payload->'description',500,false)
    AND public.content_json_int(payload->'sortOrder',1,9999)
    AND (payload->'seoTitle'='null'::jsonb OR public.content_json_text(payload->'seoTitle',70,true))
    AND (payload->'seoDescription'='null'::jsonb OR public.content_json_text(payload->'seoDescription',160,true));
END;
$$;

CREATE TABLE public.content_page (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) IS NOT DISTINCT FROM 4),
  kind text COLLATE "C" NOT NULL CHECK (kind IN ('SERVICE','PANEL','ARTICLE','CASE')),
  slug varchar(120) COLLATE "C" NOT NULL UNIQUE,
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  latest_revision_id uuid NOT NULL UNIQUE,
  current_draft_revision_id uuid UNIQUE,
  published_revision_id uuid UNIQUE,
  published_sort_order integer CHECK (published_sort_order BETWEEN 1 AND 9999),
  created_at timestamptz(6) NOT NULL DEFAULT transaction_timestamp(),
  updated_at timestamptz(6) NOT NULL DEFAULT transaction_timestamp(),
  CONSTRAINT content_page_slug_grammar CHECK (
    slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND slug NOT IN
      ('catalog','panels','engineering','articles','cases','request-quote','staff','api','health','robots','sitemap','preview','new','edit')
    AND (slug NOT IN ('automation','monitoring','distribution','building-systems') OR kind='PANEL')
    AND (slug NOT IN ('design','programming','commissioning') OR kind='SERVICE')
  ),
  CONSTRAINT content_page_pointer_shape CHECK (
    (current_draft_revision_id IS NULL OR current_draft_revision_id=latest_revision_id)
    AND (current_draft_revision_id IS NULL OR published_revision_id IS NULL OR current_draft_revision_id<>published_revision_id)
    AND ((published_revision_id IS NULL)=(published_sort_order IS NULL))
  )
);

CREATE TABLE public.content_revision (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) IS NOT DISTINCT FROM 4),
  page_id uuid NOT NULL REFERENCES public.content_page(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  revision_no integer NOT NULL CHECK (revision_no>0),
  schema_version integer NOT NULL CHECK (schema_version=1),
  payload jsonb NOT NULL CHECK (public.content_payload_shape_valid(payload)),
  sort_order integer NOT NULL CHECK (sort_order BETWEEN 1 AND 9999),
  source_reference varchar(120) COLLATE "C" CHECK (source_reference IS NULL OR public.content_ref_valid(source_reference)),
  author_staff_user_id uuid NOT NULL REFERENCES public.staff_user(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz(6) NOT NULL DEFAULT transaction_timestamp(),
  UNIQUE(id,page_id),
  UNIQUE(page_id,revision_no),
  CONSTRAINT content_revision_order CHECK (public.content_json_int(payload->'sortOrder',1,9999) AND payload->'sortOrder'=to_jsonb(sort_order))
);
ALTER TABLE public.content_page
  ADD CONSTRAINT content_page_latest_fk FOREIGN KEY(latest_revision_id,id) REFERENCES public.content_revision(id,page_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT content_page_draft_fk FOREIGN KEY(current_draft_revision_id,id) REFERENCES public.content_revision(id,page_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT content_page_published_fk FOREIGN KEY(published_revision_id,id) REFERENCES public.content_revision(id,page_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE public.content_publication_decision (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) IS NOT DISTINCT FROM 4),
  page_id uuid NOT NULL REFERENCES public.content_page(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  revision_id uuid NOT NULL,
  version integer NOT NULL CHECK (version>1),
  action text NOT NULL CHECK (action IN ('PUBLISH','WITHDRAW')),
  actor_staff_user_id uuid NOT NULL REFERENCES public.staff_user(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  decided_at timestamptz(6) NOT NULL DEFAULT transaction_timestamp(),
  request_id uuid NOT NULL UNIQUE,
  owner_approval_reference varchar(120) COLLATE "C",
  engineering_approval_reference varchar(120) COLLATE "C",
  confirmed_facts_and_rights boolean,
  withdraw_reason text,
  UNIQUE(page_id,version),
  UNIQUE(revision_id,action),
  CONSTRAINT content_decision_revision_fk FOREIGN KEY(revision_id,page_id) REFERENCES public.content_revision(id,page_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT content_decision_shape CHECK (
    (action='PUBLISH' AND public.content_ref_valid(owner_approval_reference)
      AND (engineering_approval_reference IS NULL OR public.content_ref_valid(engineering_approval_reference))
      AND confirmed_facts_and_rights IS TRUE AND withdraw_reason IS NULL)
    OR
    (action='WITHDRAW' AND owner_approval_reference IS NULL AND engineering_approval_reference IS NULL
      AND confirmed_facts_and_rights IS NULL AND withdraw_reason IS NOT NULL AND withdraw_reason IN ('OWNER_REQUESTED','CONTENT_CORRECTION','RIGHTS_REVOKED'))
  )
);

CREATE INDEX content_page_kind_slug_idx ON public.content_page(kind,slug);
CREATE INDEX content_page_public_order_idx ON public.content_page(kind,published_sort_order,slug COLLATE "C") WHERE published_revision_id IS NOT NULL;
CREATE INDEX content_revision_history_idx ON public.content_revision(page_id,revision_no DESC);
CREATE INDEX content_decision_history_idx ON public.content_publication_decision(page_id,version DESC);

-- Strict append-only audit validator; add only these exact actions; delegate
-- every non-content action to the existing implementation.
CREATE FUNCTION public.content_audit_event_valid(p_action text,p_outcome text,p_reason text,p_changes jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
DECLARE
  fields text[];
  ordered jsonb;
  count_all integer;
  count_distinct integer;
  allowed_states text[]:=ARRAY['DRAFT_ONLY','PUBLISHED','PUBLISHED_WITH_DRAFT','WITHDRAWN','WITHDRAWN_WITH_DRAFT'];
  denied text[]:=ARRAY['AUTH_REQUIRED','FORBIDDEN','PASSWORD_CHANGE_REQUIRED','VERSION_CONFLICT','INVALID_STATE_TRANSITION','VALIDATION_ERROR','NOT_FOUND','SLUG_CONFLICT','PUBLICATION_NOT_READY'];
BEGIN
  IF p_action NOT IN ('content.page.created','content.draft.saved','content.page.published','content.page.withdrawn','content.permissions.initialized') THEN RETURN false; END IF;
  IF p_action='content.permissions.initialized' THEN
    denied:=ARRAY['OWNER_APPROVAL_REQUIRED','INITIAL_GRANT_ALREADY_USED','TARGET_NOT_ELIGIBLE','LAST_ADMIN_REQUIRED','VALIDATION_ERROR'];
  END IF;
  IF p_outcome='DENIED' THEN RETURN COALESCE(p_reason=ANY(denied) AND p_changes='{}'::jsonb,false); END IF;
  IF p_outcome='FAILURE' THEN RETURN COALESCE(p_reason IN ('DEPENDENCY_UNAVAILABLE','INTERNAL_ERROR','AUDIT_UNAVAILABLE') AND p_changes='{}'::jsonb,false); END IF;
  IF p_outcome IS DISTINCT FROM 'SUCCESS' THEN RETURN false; END IF;
  IF p_action='content.permissions.initialized' THEN
    RETURN COALESCE(
      p_reason='OWNER_APPROVED' AND public.content_exact_keys(p_changes,ARRAY['targetUserId','roleId','permissionCodes','approvalReferenceSha256','version','revokedSessionCount'])
      AND jsonb_typeof(p_changes->'targetUserId')='string'
      AND (p_changes->>'targetUserId') COLLATE "C" ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      AND jsonb_typeof(p_changes->'roleId')='string'
      AND (p_changes->>'roleId') COLLATE "C" ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      AND p_changes->'permissionCodes'='["content.pages.read","content.pages.write","content.pages.publish"]'::jsonb
      AND jsonb_typeof(p_changes->'approvalReferenceSha256')='string'
      AND (p_changes->>'approvalReferenceSha256') COLLATE "C" ~ '^[0-9a-f]{64}$'
      AND public.content_json_int(p_changes->'version',2,2147483647)
      AND public.content_json_int(p_changes->'revokedSessionCount',0,2147483647),false);
  END IF;
  fields:=ARRAY['version','revisionId','state'];
  IF p_action<>'content.page.created' THEN fields:=fields||ARRAY['expectedVersion','previousState']; END IF;
  IF p_action IN ('content.page.created','content.draft.saved') THEN fields:=fields||ARRAY['changedFields']; END IF;
  IF NOT public.content_exact_keys(p_changes,fields)
     OR NOT public.content_json_int(p_changes->'version',1,2147483647)
     OR jsonb_typeof(p_changes->'revisionId') IS DISTINCT FROM 'string'
     OR NOT COALESCE((p_changes->>'revisionId') COLLATE "C" ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$',false)
     OR NOT COALESCE((p_changes->>'state')=ANY(allowed_states),false) THEN RETURN false; END IF;
  IF p_action='content.page.created' THEN
    IF p_reason IS DISTINCT FROM 'DRAFT_CREATED' OR p_changes->'version'<>'1'::jsonb OR p_changes->>'state'<>'DRAFT_ONLY' THEN RETURN false; END IF;
  ELSE
    IF NOT public.content_json_int(p_changes->'expectedVersion',1,2147483646)
      OR (p_changes->>'version')::numeric<>(p_changes->>'expectedVersion')::numeric+1
      OR NOT COALESCE((p_changes->>'previousState')=ANY(allowed_states),false) THEN RETURN false; END IF;
    IF p_action='content.draft.saved' AND (p_reason IS DISTINCT FROM 'DRAFT_SAVED' OR p_changes->>'state' NOT IN ('DRAFT_ONLY','PUBLISHED_WITH_DRAFT','WITHDRAWN_WITH_DRAFT')) THEN RETURN false; END IF;
    IF p_action='content.page.published' AND (p_reason IS DISTINCT FROM 'OWNER_APPROVED' OR p_changes->>'state'<>'PUBLISHED') THEN RETURN false; END IF;
    IF p_action='content.page.withdrawn' AND (p_reason IS NULL OR p_reason NOT IN ('OWNER_REQUESTED','CONTENT_CORRECTION','RIGHTS_REVOKED') OR p_changes->>'state'<>'WITHDRAWN') THEN RETURN false; END IF;
  END IF;
  IF p_action IN ('content.page.created','content.draft.saved') THEN
    IF jsonb_typeof(p_changes->'changedFields') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_changes->'changedFields') e(item)
      WHERE jsonb_typeof(e.item) IS DISTINCT FROM 'string' OR (e.item #>> '{}') NOT IN
        ('title','description','sortOrder','seoTitle','seoDescription','inputs','items','options','documents','overviewIntro','overviewBullets','panelMode','bom','introduction','explanation','conclusions','recommendations','objectDescription','task','workPerformed','result','sourceReference')) THEN RETURN false; END IF;
    SELECT count(*),count(DISTINCT value),COALESCE(to_jsonb(array_agg(value ORDER BY value COLLATE "C")),'[]'::jsonb)
      INTO count_all,count_distinct,ordered FROM jsonb_array_elements_text(p_changes->'changedFields') x(value);
    IF count_all<>count_distinct OR ordered<>p_changes->'changedFields' THEN RETURN false; END IF;
  END IF;
  RETURN true;
END;
$$;

ALTER FUNCTION public.audit_event_valid(text,text,text,jsonb) RENAME TO audit_event_valid_pre_r1_018;
CREATE FUNCTION public.audit_event_valid(p_action text,p_outcome text,p_reason text,p_changes jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN p_action LIKE 'content.%'
    THEN public.content_audit_event_valid(p_action,p_outcome,p_reason,p_changes)
    ELSE public.audit_event_valid_pre_r1_018(p_action,p_outcome,p_reason,p_changes)
  END;
$$;
ALTER TABLE public.audit_event DROP CONSTRAINT audit_event_registry_check;
ALTER TABLE public.audit_event ADD CONSTRAINT audit_event_registry_check CHECK (public.audit_event_valid(action,outcome,reason_code,changes));

-- Add one new entity type without retyping/reducing any old allowlist.
DO $content_audit_entity$
DECLARE previous text;
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO previous FROM pg_constraint
   WHERE conrelid='public.audit_event'::regclass AND conname='audit_event_entity_type_check';
  IF previous IS NULL OR position('ContentPage' in previous)>0 OR position('StaffUser' in previous)=0 THEN
    RAISE EXCEPTION 'R1-018_AUDIT_ENTITY_BASELINE_MISMATCH';
  END IF;
  ALTER TABLE public.audit_event DROP CONSTRAINT audit_event_entity_type_check;
  EXECUTE format('ALTER TABLE public.audit_event ADD CONSTRAINT audit_event_entity_type_check CHECK ((%s) OR entity_type = %L)',previous,'ContentPage');
END;
$content_audit_entity$;

ALTER TABLE public.audit_event ADD CONSTRAINT audit_event_content_actor_entity_check CHECK (
  (action NOT LIKE 'content.%' AND entity_type IS DISTINCT FROM 'ContentPage')
  OR (
    action IN ('content.page.created','content.draft.saved','content.page.published','content.page.withdrawn')
    AND actor_kind='STAFF' AND source_hash IS NULL
    AND ((outcome='SUCCESS' AND entity_type IS NOT DISTINCT FROM 'ContentPage') OR
         (outcome<>'SUCCESS' AND (entity_type IS NULL OR entity_type='ContentPage')))
  )
  OR (
    action='content.permissions.initialized' AND actor_kind='OPERATOR' AND source_hash IS NULL
    AND ((outcome='SUCCESS' AND entity_type IS NOT DISTINCT FROM 'Role' AND changes->>'roleId'=entity_id::text)
      OR (outcome<>'SUCCESS' AND (entity_type IS NULL OR entity_type='Role')))
  )
);
CREATE UNIQUE INDEX content_audit_page_version_uq ON public.audit_event(entity_id, (changes->'version'))
  WHERE outcome='SUCCESS' AND action IN ('content.page.created','content.draft.saved','content.page.published','content.page.withdrawn');
CREATE UNIQUE INDEX content_audit_revision_saved_uq ON public.audit_event(entity_id, (changes->'revisionId'))
  WHERE outcome='SUCCESS' AND action IN ('content.page.created','content.draft.saved');
CREATE UNIQUE INDEX content_initializer_once_uq ON public.audit_event(action)
  WHERE action='content.permissions.initialized' AND outcome='SUCCESS';

-- Extend the previous exact legacy permission enum for ordinary role audit,
-- preserving every prior value/body. Fail if the exact prior anchor vanished.
DO $content_permission_audit$
DECLARE definition text;
DECLARE anchor text := '''ingestion.reconcile.execute''';
BEGIN
 SELECT pg_get_functiondef('public.audit_event_valid_r1_002(text,text,text,jsonb)'::regprocedure) INTO definition;
 IF definition IS NULL OR (length(definition)-length(replace(definition,anchor,'')))<>length(anchor)
    OR position('content.pages.' in definition)>0 THEN RAISE EXCEPTION 'R1-018_AUDIT_PERMISSION_BASELINE_MISMATCH'; END IF;
 EXECUTE replace(definition,anchor,anchor||',''content.pages.read'',''content.pages.write'',''content.pages.publish''');
END;
$content_permission_audit$;

-- Commands append immutable snapshots/decisions and change root pointers.
CREATE FUNCTION public.content_reject_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'CONTENT_IMMUTABLE_HISTORY' USING ERRCODE='55000'; END;
$$;
CREATE TRIGGER content_page_no_delete BEFORE DELETE ON public.content_page FOR EACH ROW EXECUTE FUNCTION public.content_reject_immutable();
CREATE TRIGGER content_page_no_truncate BEFORE TRUNCATE ON public.content_page FOR EACH STATEMENT EXECUTE FUNCTION public.content_reject_immutable();
CREATE TRIGGER content_revision_no_update_delete BEFORE UPDATE OR DELETE ON public.content_revision FOR EACH ROW EXECUTE FUNCTION public.content_reject_immutable();
CREATE TRIGGER content_revision_no_truncate BEFORE TRUNCATE ON public.content_revision FOR EACH STATEMENT EXECUTE FUNCTION public.content_reject_immutable();
CREATE TRIGGER content_decision_no_update_delete BEFORE UPDATE OR DELETE ON public.content_publication_decision FOR EACH ROW EXECUTE FUNCTION public.content_reject_immutable();
CREATE TRIGGER content_decision_no_truncate BEFORE TRUNCATE ON public.content_publication_decision FOR EACH STATEMENT EXECUTE FUNCTION public.content_reject_immutable();

CREATE FUNCTION public.content_page_before_write() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   IF NEW.version<>1 OR NEW.current_draft_revision_id IS DISTINCT FROM NEW.latest_revision_id OR NEW.published_revision_id IS NOT NULL THEN
     RAISE EXCEPTION 'CONTENT_INVALID_CREATE' USING ERRCODE='23514';
   END IF;
 ELSE
   IF NEW.id<>OLD.id OR NEW.kind<>OLD.kind OR NEW.slug<>OLD.slug OR NEW.created_at<>OLD.created_at
      OR NEW.version::bigint<>OLD.version::bigint+1 THEN
     RAISE EXCEPTION 'CONTENT_INVALID_ROOT_TRANSITION' USING ERRCODE='23514';
   END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER content_page_before_write BEFORE INSERT OR UPDATE ON public.content_page FOR EACH ROW EXECUTE FUNCTION public.content_page_before_write();

CREATE FUNCTION public.content_revision_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE root public.content_page%ROWTYPE;
DECLARE last_no integer;
BEGIN
 SELECT * INTO root FROM public.content_page WHERE id=NEW.page_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_REVISION_PAGE_MISSING' USING ERRCODE='23503'; END IF;
 SELECT COALESCE(max(revision_no),0) INTO last_no FROM public.content_revision WHERE page_id=NEW.page_id;
 IF NEW.revision_no::bigint<>last_no::bigint+1 OR NEW.payload->>'kind' IS DISTINCT FROM root.kind THEN
   RAISE EXCEPTION 'CONTENT_INVALID_REVISION' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER content_revision_before_insert BEFORE INSERT ON public.content_revision FOR EACH ROW EXECUTE FUNCTION public.content_revision_before_insert();

CREATE FUNCTION public.content_payload_ready(payload jsonb) RETURNS boolean LANGUAGE plpgsql
STABLE SET search_path = pg_catalog, public AS $$
DECLARE kind text:=payload->>'kind';
BEGIN
 IF NOT public.content_payload_shape_valid(payload) OR NOT public.content_json_text(payload->'title',160,true)
    OR NOT public.content_json_text(payload->'description',500,true) THEN RETURN false; END IF;
 IF kind IN ('SERVICE','PANEL') THEN
   IF jsonb_array_length(payload->'inputs')=0 OR jsonb_array_length(payload->'items')=0 THEN RETURN false; END IF;
   IF kind='SERVICE' AND (NOT public.content_json_text(payload->'overviewIntro',500,true) OR jsonb_array_length(payload->'overviewBullets')=0) THEN RETURN false; END IF;
   IF kind='PANEL' AND payload->>'panelMode'='STANDARD' AND jsonb_array_length(payload->'bom')=0 THEN RETURN false; END IF;
 ELSIF kind='ARTICLE' THEN
   IF NOT public.content_json_text(payload->'introduction',2000,true) OR NOT public.content_json_text(payload->'explanation',6000,true)
      OR NOT public.content_json_text(payload->'conclusions',2000,true) THEN RETURN false; END IF;
 ELSIF kind='CASE' THEN
   IF NOT public.content_json_text(payload->'objectDescription',2000,true) OR NOT public.content_json_text(payload->'task',2000,true)
      OR NOT public.content_json_text(payload->'workPerformed',6000,true) OR NOT public.content_json_text(payload->'result',2000,true) THEN RETURN false; END IF;
 ELSE RETURN false;
 END IF;
 RETURN true;
END;
$$;

CREATE FUNCTION public.content_decision_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE root public.content_page%ROWTYPE;
DECLARE rev public.content_revision%ROWTYPE;
BEGIN
 SELECT * INTO root FROM public.content_page WHERE id=NEW.page_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_DECISION_PAGE_MISSING' USING ERRCODE='23503'; END IF;
 SELECT * INTO rev FROM public.content_revision WHERE id=NEW.revision_id AND page_id=NEW.page_id;
 IF NOT FOUND OR NEW.version::bigint<>root.version::bigint+1 THEN RAISE EXCEPTION 'CONTENT_INVALID_DECISION' USING ERRCODE='23514'; END IF;
 IF NEW.action='PUBLISH' THEN
   IF NEW.revision_id IS DISTINCT FROM root.current_draft_revision_id OR rev.source_reference IS NULL
      OR NOT public.content_payload_ready(rev.payload)
      OR ((rev.payload->>'kind'='PANEL' AND rev.payload->>'panelMode'='STANDARD') IS TRUE)<> (NEW.engineering_approval_reference IS NOT NULL) THEN
     RAISE EXCEPTION 'CONTENT_INVALID_PUBLISH_DECISION' USING ERRCODE='23514';
   END IF;
   IF rev.payload->>'kind'='PANEL' AND rev.payload->>'panelMode'='STANDARD' THEN
     -- Match R1-004 findPublicCard exactly for referenced PRODUCT targets;
     -- hold product roots sorted by UUID, then recheck after all lock waits.
     PERFORM p.id FROM public.catalog_product p
      WHERE p.slug IN (SELECT item->'reference'->>'productSlug' FROM jsonb_array_elements(rev.payload->'bom') e(item)
        WHERE item->'reference'->>'kind'='PRODUCT') ORDER BY p.id FOR UPDATE;
     IF EXISTS(
       SELECT 1 FROM jsonb_array_elements(rev.payload->'bom') e(item)
       WHERE item->'reference'->>'kind'='PRODUCT' AND NOT EXISTS(
         SELECT 1 FROM public.catalog_product p
         JOIN public.catalog_product_revision r ON r.id=p.published_revision_id AND r.product_id=p.id
         JOIN public.category c ON c.id=r.category_id AND c.state='ACTIVE'
         LEFT JOIN public.brand b ON b.id=r.brand_id AND b.state='ACTIVE'
         WHERE p.slug=e.item->'reference'->>'productSlug' AND p.publication_state<>'ARCHIVED'
           AND p.published_revision_id IS NOT NULL AND r.state='PUBLISHED' AND (r.brand_id IS NULL OR b.id IS NOT NULL)
       )
     ) THEN RAISE EXCEPTION 'CONTENT_PRODUCT_NOT_PUBLISHED' USING ERRCODE='23514'; END IF;
   END IF;
 ELSIF NEW.action='WITHDRAW' THEN
   IF NEW.revision_id IS DISTINCT FROM root.published_revision_id THEN RAISE EXCEPTION 'CONTENT_INVALID_WITHDRAW_DECISION' USING ERRCODE='23514'; END IF;
 ELSE RAISE EXCEPTION 'CONTENT_INVALID_DECISION_ACTION' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER content_decision_before_insert BEFORE INSERT ON public.content_publication_decision FOR EACH ROW EXECUTE FUNCTION public.content_decision_before_insert();

CREATE FUNCTION public.content_state_at(p_page uuid,p_version integer,p_draft uuid,p_published uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
 SELECT CASE
  WHEN p_published IS NOT NULL THEN CASE WHEN p_draft IS NOT NULL THEN 'PUBLISHED_WITH_DRAFT' ELSE 'PUBLISHED' END
  WHEN EXISTS(SELECT 1 FROM public.content_publication_decision d WHERE d.page_id=p_page AND d.version<=p_version AND d.action='PUBLISH')
    THEN CASE WHEN p_draft IS NOT NULL THEN 'WITHDRAWN_WITH_DRAFT' ELSE 'WITHDRAWN' END
  ELSE 'DRAFT_ONLY' END;
$$;

CREATE FUNCTION public.content_diff_fields(old_payload jsonb,new_payload jsonb,old_source text,new_source text,is_create boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
 SELECT COALESCE(to_jsonb(array_agg(k ORDER BY k COLLATE "C")),'[]'::jsonb)
 FROM (
   SELECT k FROM jsonb_object_keys(new_payload) x(k)
    WHERE k<>'kind' AND (is_create OR old_payload->k IS DISTINCT FROM new_payload->k)
   UNION ALL SELECT 'sourceReference' WHERE is_create OR old_source IS DISTINCT FROM new_source
 ) diff;
$$;

CREATE FUNCTION public.content_assert_final_root(p_page uuid) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE root public.content_page%ROWTYPE;
DECLARE latest uuid;
BEGIN
 SELECT * INTO root FROM public.content_page WHERE id=p_page;
 SELECT id INTO latest FROM public.content_revision WHERE page_id=p_page ORDER BY revision_no DESC LIMIT 1;
 IF root.id IS NULL OR latest IS DISTINCT FROM root.latest_revision_id THEN RAISE EXCEPTION 'CONTENT_LATEST_NOT_GREATEST' USING ERRCODE='23514'; END IF;
 IF root.published_revision_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM public.content_revision r JOIN public.content_publication_decision d
     ON d.page_id=r.page_id AND d.revision_id=r.id AND d.action='PUBLISH'
   WHERE r.id=root.published_revision_id AND r.page_id=root.id AND r.sort_order=root.published_sort_order AND d.version<=root.version
 ) THEN RAISE EXCEPTION 'CONTENT_PUBLIC_POINTER_UNATTESTED' USING ERRCODE='23514'; END IF;
END;
$$;

CREATE FUNCTION public.content_page_deferred_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
 rev public.content_revision%ROWTYPE;
 old_rev public.content_revision%ROWTYPE;
 decision public.content_publication_decision%ROWTYPE;
 expected_changes jsonb;
 expected_action text;
 expected_reason text;
 expected_actor uuid;
 expected_request uuid;
 previous_state text;
 next_state text;
 found_audit integer;
BEGIN
 SELECT * INTO rev FROM public.content_revision WHERE id=NEW.latest_revision_id AND page_id=NEW.id;
 IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_LATEST_MISSING' USING ERRCODE='23514'; END IF;
 next_state:=public.content_state_at(NEW.id,NEW.version,NEW.current_draft_revision_id,NEW.published_revision_id);
 IF TG_OP='INSERT' THEN
   IF rev.revision_no<>1 THEN RAISE EXCEPTION 'CONTENT_INITIAL_REVISION_REQUIRED' USING ERRCODE='23514'; END IF;
   expected_action:='content.page.created'; expected_reason:='DRAFT_CREATED'; expected_actor:=rev.author_staff_user_id;
   expected_changes:=jsonb_build_object('version',NEW.version,'revisionId',rev.id,'state',next_state,
     'changedFields',public.content_diff_fields(NULL,rev.payload,NULL,rev.source_reference,true));
 ELSE
   SELECT * INTO old_rev FROM public.content_revision WHERE id=OLD.latest_revision_id AND page_id=OLD.id;
   IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_OLD_LATEST_MISSING' USING ERRCODE='23514'; END IF;
   previous_state:=public.content_state_at(OLD.id,OLD.version,OLD.current_draft_revision_id,OLD.published_revision_id);
   IF NEW.latest_revision_id IS DISTINCT FROM OLD.latest_revision_id THEN
     IF rev.revision_no::bigint<>old_rev.revision_no::bigint+1
       OR NEW.current_draft_revision_id IS DISTINCT FROM NEW.latest_revision_id
       OR NEW.published_revision_id IS DISTINCT FROM OLD.published_revision_id
       OR NEW.published_sort_order IS DISTINCT FROM OLD.published_sort_order THEN
       RAISE EXCEPTION 'CONTENT_INVALID_SAVE_TRANSITION' USING ERRCODE='23514';
     END IF;
     expected_action:='content.draft.saved';expected_reason:='DRAFT_SAVED';expected_actor:=rev.author_staff_user_id;
     expected_changes:=jsonb_build_object('expectedVersion',OLD.version,'version',NEW.version,'revisionId',rev.id,
         'previousState',previous_state,'state',next_state,
         'changedFields',public.content_diff_fields(old_rev.payload,rev.payload,old_rev.source_reference,rev.source_reference,false));
   ELSE
     SELECT * INTO decision FROM public.content_publication_decision WHERE page_id=NEW.id AND version=NEW.version;
     IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_DECISION_REQUIRED' USING ERRCODE='23514'; END IF;
     expected_actor:=decision.actor_staff_user_id;expected_request:=decision.request_id;
     IF decision.action='PUBLISH' THEN
       IF OLD.current_draft_revision_id IS NULL OR NEW.published_revision_id IS DISTINCT FROM OLD.current_draft_revision_id
          OR NEW.published_revision_id IS DISTINCT FROM decision.revision_id
          OR NEW.current_draft_revision_id IS NOT NULL OR NEW.published_sort_order IS DISTINCT FROM rev.sort_order THEN
         RAISE EXCEPTION 'CONTENT_INVALID_PUBLISH_TRANSITION' USING ERRCODE='23514';
       END IF;
       expected_action:='content.page.published';expected_reason:='OWNER_APPROVED';
     ELSIF decision.action='WITHDRAW' THEN
       IF OLD.published_revision_id IS NULL OR decision.revision_id IS DISTINCT FROM OLD.published_revision_id
          OR NEW.published_revision_id IS NOT NULL OR NEW.current_draft_revision_id IS NOT NULL OR NEW.published_sort_order IS NOT NULL THEN
         RAISE EXCEPTION 'CONTENT_INVALID_WITHDRAW_TRANSITION' USING ERRCODE='23514';
       END IF;
       expected_action:='content.page.withdrawn';expected_reason:=decision.withdraw_reason;
     ELSE RAISE EXCEPTION 'CONTENT_DECISION_ACTION_INVALID' USING ERRCODE='23514';
     END IF;
     expected_changes:=jsonb_build_object('expectedVersion',OLD.version,'version',NEW.version,
       'revisionId',decision.revision_id,'previousState',previous_state,'state',next_state);
   END IF;
 END IF;
 IF expected_request IS NULL AND EXISTS (SELECT 1 FROM public.content_publication_decision WHERE page_id=NEW.id AND version=NEW.version)
   THEN RAISE EXCEPTION 'CONTENT_UNEXPECTED_DECISION' USING ERRCODE='23514'; END IF;
 SELECT count(*) INTO found_audit FROM public.audit_event a
   WHERE a.action=expected_action AND a.entity_type='ContentPage' AND a.entity_id=NEW.id AND a.actor_kind='STAFF'
     AND a.actor_user_id=expected_actor AND a.outcome='SUCCESS' AND a.reason_code=expected_reason
     AND a.changes=expected_changes AND (expected_request IS NULL OR a.request_id=expected_request);
 IF found_audit<>1 THEN RAISE EXCEPTION 'CONTENT_SUCCESS_AUDIT_REQUIRED' USING ERRCODE='23514'; END IF;
 PERFORM public.content_assert_final_root(NEW.id);
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER content_page_deferred_guard AFTER INSERT OR UPDATE ON public.content_page
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.content_page_deferred_guard();

CREATE FUNCTION public.content_revision_deferred_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE matches integer;
BEGIN
 PERFORM public.content_assert_final_root(NEW.page_id);
 SELECT count(*) INTO matches FROM public.audit_event a WHERE a.entity_type='ContentPage' AND a.entity_id=NEW.page_id
   AND a.action IN ('content.page.created','content.draft.saved') AND a.outcome='SUCCESS'
   AND a.actor_user_id=NEW.author_staff_user_id AND a.changes->'revisionId'=to_jsonb(NEW.id);
 IF matches<>1 THEN RAISE EXCEPTION 'CONTENT_REVISION_AUDIT_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER content_revision_deferred_guard AFTER INSERT ON public.content_revision
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.content_revision_deferred_guard();

CREATE FUNCTION public.content_decision_deferred_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE matches integer;
BEGIN
 PERFORM public.content_assert_final_root(NEW.page_id);
 IF NOT EXISTS (SELECT 1 FROM public.content_page WHERE id=NEW.page_id AND version>=NEW.version) THEN RAISE EXCEPTION 'CONTENT_ORPHAN_DECISION' USING ERRCODE='23514'; END IF;
 SELECT count(*) INTO matches FROM public.audit_event a WHERE a.entity_type='ContentPage' AND a.entity_id=NEW.page_id
   AND a.action=CASE NEW.action WHEN 'PUBLISH' THEN 'content.page.published' ELSE 'content.page.withdrawn' END
   AND a.outcome='SUCCESS' AND a.actor_user_id=NEW.actor_staff_user_id AND a.request_id=NEW.request_id
   AND a.changes->'revisionId'=to_jsonb(NEW.revision_id) AND a.changes->'version'=to_jsonb(NEW.version);
 IF matches<>1 THEN RAISE EXCEPTION 'CONTENT_DECISION_AUDIT_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER content_decision_deferred_guard AFTER INSERT ON public.content_publication_decision
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.content_decision_deferred_guard();

CREATE FUNCTION public.content_audit_success_deferred_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_result_version integer;
DECLARE v_revision_id uuid;
BEGIN
 IF NEW.outcome<>'SUCCESS' OR NEW.action NOT IN ('content.page.created','content.draft.saved','content.page.published','content.page.withdrawn') THEN RETURN NULL; END IF;
 v_result_version:=(NEW.changes->>'version')::numeric::integer;
 v_revision_id:=(NEW.changes->>'revisionId')::uuid;
 IF NOT EXISTS (SELECT 1 FROM public.content_page WHERE id=NEW.entity_id AND version>=v_result_version)
   THEN RAISE EXCEPTION 'CONTENT_ORPHAN_SUCCESS_AUDIT' USING ERRCODE='23514'; END IF;
 IF NEW.action IN ('content.page.created','content.draft.saved') THEN
   IF NOT EXISTS(SELECT 1 FROM public.content_revision r WHERE r.id=v_revision_id AND r.page_id=NEW.entity_id AND r.author_staff_user_id=NEW.actor_user_id)
     THEN RAISE EXCEPTION 'CONTENT_ORPHAN_REVISION_AUDIT' USING ERRCODE='23514'; END IF;
 ELSE
   IF NOT EXISTS(SELECT 1 FROM public.content_publication_decision d WHERE d.page_id=NEW.entity_id AND d.revision_id=v_revision_id
     AND d.version=v_result_version AND d.actor_staff_user_id=NEW.actor_user_id AND d.request_id=NEW.request_id
     AND d.action=CASE NEW.action WHEN 'content.page.published' THEN 'PUBLISH' ELSE 'WITHDRAW' END)
     THEN RAISE EXCEPTION 'CONTENT_ORPHAN_DECISION_AUDIT' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER content_audit_success_deferred_guard AFTER INSERT ON public.audit_event
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (NEW.outcome='SUCCESS' AND NEW.action IN ('content.page.created','content.draft.saved','content.page.published','content.page.withdrawn'))
 EXECUTE FUNCTION public.content_audit_success_deferred_guard();

-- A claimed initializer SUCCESS must describe the actual atomic role grant
-- and session invalidation, not an unattached/fake audit row.
CREATE FUNCTION public.content_initializer_audit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_target uuid := (NEW.changes->>'targetUserId')::uuid;
DECLARE v_count integer := (NEW.changes->>'revokedSessionCount')::numeric::integer;
DECLARE v_version integer := (NEW.changes->>'version')::numeric::integer;
DECLARE u public.staff_user%ROWTYPE;
DECLARE actual_codes text[];
DECLARE revoke_audits integer;
BEGIN
 SELECT * INTO u FROM public.staff_user WHERE id=v_target;
 IF NOT FOUND OR u.state<>'ACTIVE' OR u.password_change_required OR u.version<>v_version
    OR NOT EXISTS(SELECT 1 FROM public.role r WHERE r.id=NEW.entity_id AND r.state='ACTIVE' AND r.code='content-bootstrap-'||NEW.request_id::text)
    OR (SELECT count(*) FROM public.user_role WHERE role_id=NEW.entity_id)<>1
    OR NOT EXISTS(SELECT 1 FROM public.user_role WHERE role_id=NEW.entity_id AND staff_user_id=v_target)
    OR EXISTS(SELECT 1 FROM public.staff_session WHERE staff_user_id=v_target AND revoked_at IS NULL)
    OR (SELECT count(*) FROM public.staff_session WHERE staff_user_id=v_target AND revoked_at=u.updated_at AND revocation_reason='ROLE_ASSIGNED')<>v_count
    THEN RAISE EXCEPTION 'CONTENT_INITIALIZER_GRANT_AUDIT_MISMATCH' USING ERRCODE='23514'; END IF;
 SELECT array_agg(p.code ORDER BY p.code COLLATE "C") INTO actual_codes FROM public.role_permission rp
   JOIN public.permission p ON p.id=rp.permission_id WHERE rp.role_id=NEW.entity_id;
 IF actual_codes IS DISTINCT FROM ARRAY['content.pages.publish','content.pages.read','content.pages.write'] THEN
   RAISE EXCEPTION 'CONTENT_INITIALIZER_PERMISSION_AUDIT_MISMATCH' USING ERRCODE='23514';
 END IF;
 SELECT count(*) INTO revoke_audits FROM public.audit_event a WHERE a.action='staff.sessions.revoked'
   AND a.outcome='SUCCESS' AND a.actor_kind='OPERATOR' AND a.operator_label IS NOT DISTINCT FROM NEW.operator_label
   AND a.entity_type='StaffUser' AND a.entity_id=v_target AND a.request_id=NEW.request_id AND a.reason_code='ROLE_ASSIGNED'
   AND a.changes=jsonb_build_object('targetUserId',v_target,'count',v_count);
 IF revoke_audits<>(CASE WHEN v_count>0 THEN 1 ELSE 0 END) THEN
   RAISE EXCEPTION 'CONTENT_INITIALIZER_REVOKE_AUDIT_MISMATCH' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER content_initializer_audit_guard AFTER INSERT ON public.audit_event
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (NEW.action='content.permissions.initialized' AND NEW.outcome='SUCCESS')
 EXECUTE FUNCTION public.content_initializer_audit_guard();

DO $content_registry$
BEGIN
 IF EXISTS(SELECT 1 FROM public.permission WHERE code LIKE 'content.%') THEN
   RAISE EXCEPTION 'R1-018_PERMISSION_REGISTRY_NOT_EMPTY';
 END IF;
END;
$content_registry$;
INSERT INTO public.permission(id,code,description) VALUES
 ('a0180001-0000-4000-8000-000000000001','content.pages.read','Read fixed-template pages and saved draft preview'),
 ('a0180001-0000-4000-8000-000000000002','content.pages.write','Create and save fixed-template draft revisions'),
 ('a0180001-0000-4000-8000-000000000003','content.pages.publish','Explicitly publish or withdraw reviewed content');
GRANT SELECT, INSERT, UPDATE ON public.content_page TO stdu_runtime;
GRANT SELECT, INSERT ON public.content_revision, public.content_publication_decision TO stdu_runtime;

COMMIT;
