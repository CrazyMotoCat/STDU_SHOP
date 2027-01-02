-- Read-only canonical genuine 06 A03 catalog fingerprint. Caller fixes search_path to
-- pg_catalog,public and locks the isolated tables before using this proof.
-- No row content, OIDs, filenames, nonce, credentials, or data are hashed.
WITH scoped_rel AS (
  SELECT c.*,n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='m5dev' OR (n.nspname='public' AND c.relname='audit_event')
), items(kind,name,definition) AS (
  SELECT 'namespace'::text,nspname::text,jsonb_build_array(pg_get_userbyid(nspowner),nspacl::text)
  FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','pg_toast','information_schema')
  UNION ALL
  SELECT 'relation',nspname||'.'||relname,jsonb_build_array(relkind,pg_get_userbyid(relowner),relacl::text,
    relpersistence,relrowsecurity,relforcerowsecurity,reloptions,relispartition,relreplident)
  FROM scoped_rel
  UNION ALL
  SELECT 'column',r.nspname||'.'||r.relname||'.'||a.attnum::text,jsonb_build_array(a.attname,
    format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attidentity,a.attgenerated,a.attisdropped,
    a.attacl::text,pg_get_expr(d.adbin,d.adrelid),a.attstorage,a.attcompression)
  FROM scoped_rel r JOIN pg_attribute a ON a.attrelid=r.oid AND a.attnum>0
  LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
  UNION ALL
  SELECT 'constraint',r.nspname||'.'||r.relname||'.'||c.conname,jsonb_build_array(pg_get_constraintdef(c.oid,false),
    c.convalidated,c.condeferrable,c.condeferred,c.conenforced)
  FROM scoped_rel r JOIN pg_constraint c ON c.conrelid=r.oid
  UNION ALL
  SELECT 'trigger',r.nspname||'.'||r.relname||'.'||t.tgname,jsonb_build_array(pg_get_triggerdef(t.oid,false),t.tgenabled)
  FROM scoped_rel r JOIN pg_trigger t ON t.tgrelid=r.oid AND NOT t.tgisinternal
  UNION ALL
  SELECT 'index',r.nspname||'.'||r.relname||'.'||ic.relname,jsonb_build_array(pg_get_indexdef(i.indexrelid),i.indisvalid,i.indisready,i.indislive)
  FROM scoped_rel r JOIN pg_index i ON i.indrelid=r.oid JOIN pg_class ic ON ic.oid=i.indexrelid
  UNION ALL
  SELECT 'function',n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')',
    jsonb_build_array(pg_get_functiondef(p.oid),pg_get_userbyid(p.proowner),p.proacl::text)
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='m5dev' OR (n.nspname='public' AND p.prokind='f' AND
    (p.proname LIKE 'audit_event_valid%' OR p.proname IN ('catalog_audit_event_valid','catalog_import_audit_event_valid','content_audit_event_valid',
       'content_audit_success_deferred_guard','content_initializer_audit_guard','inquiry_audit_event_valid','supplier_audit_event_valid',
       'validate_catalog_import_decision_audit','cat03_actions','cat03_audit_registry','cat03_audit_valid','cat03_plain','cat03_ref')))
  UNION ALL
  SELECT 'type',n.nspname||'.'||t.typname,jsonb_build_array(t.typtype,t.typcategory,pg_get_userbyid(t.typowner),t.typacl::text)
  FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='m5dev'
  UNION ALL
  SELECT 'policy',r.nspname||'.'||r.relname||'.'||p.polname,jsonb_build_array(p.polcmd,p.polpermissive,
    pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid))
  FROM scoped_rel r JOIN pg_policy p ON p.polrelid=r.oid
  UNION ALL
  SELECT 'permission',code,jsonb_build_array(id::text,description) FROM public.permission
  WHERE code IN ('pricing.costings.read','pricing.costings.write','pricing.procurement.select','pricing.costings.calculate','pricing.margin.decide')
)
SELECT encode(sha256(convert_to(jsonb_agg(jsonb_build_array(kind,name,definition) ORDER BY kind COLLATE "C",name COLLATE "C")::text,'UTF8')),'hex') AS fingerprint,
count(*)::integer AS objects FROM items;
