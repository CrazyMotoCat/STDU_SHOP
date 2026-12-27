-- Compatibility repair for the already approved R1-007 / R1-010 RBAC codes.
-- The retained R1-002 role-event validator omitted these exact 14 values even
-- though ordinary R1-002 grants, grant ceiling and audit metadata are required
-- by the frozen domain contracts. No new permission, grant, role, session,
-- or historical audit row is created/changed here.
BEGIN;

DO $staff_role_audit_compat$
DECLARE
  original_definition text;
  extended_definition text;
  installed_definition text;
  wrapper_definition text;
  installed_wrapper text;
  anchor constant text := '''files.metadata.read'',''catalog.references.read''';
  approved_codes text[];
  registry_matches boolean;
  quoted_codes text;
  code text;
  slot integer;
  probe jsonb;
  expected boolean;
  control_codes constant text[] := ARRAY[
    'audit.read','catalog.products.read','ingestion.read',
    'content.pages.read','catalog.products.documents.v2.read'
  ];
  unknown_codes constant text[] := ARRAY[
    'suppliers.not.approved','inquiries.not.approved','suppliers.offers.READ','audit.not.approved'
  ];
BEGIN
  -- Exact finite rows previously registered by the approved supplier/inquiry
  -- migrations. Read-only verification, never registry INSERT or role grant.
  SELECT array_agg(v.code ORDER BY v.id),
         bool_and(p.id IS NOT NULL AND p.code IS NOT DISTINCT FROM v.code AND p.description IS NOT DISTINCT FROM v.description)
    INTO approved_codes, registry_matches
    FROM (VALUES
      ('30000000-0000-4000-8000-000000000001'::uuid,'suppliers.read','Read staff supplier profiles and private supplier directory data.'),
      ('30000000-0000-4000-8000-000000000002'::uuid,'suppliers.write','Create, edit and archive supplier profiles.'),
      ('30000000-0000-4000-8000-000000000003'::uuid,'suppliers.offers.read','Read supplier offers, revisions, purchase costs and match history.'),
      ('30000000-0000-4000-8000-000000000004'::uuid,'suppliers.offers.write','Create, revise and archive supplier offers.'),
      ('30000000-0000-4000-8000-000000000005'::uuid,'suppliers.matches.decide','Create, decide and unlink individual exact identity match proposals.'),
      ('40000000-0000-4000-8000-000000000001'::uuid,'inquiries.read_assigned','Read inquiries assigned to the current staff member.'),
      ('40000000-0000-4000-8000-000000000002'::uuid,'inquiries.read_all','Read all staff inquiries.'),
      ('40000000-0000-4000-8000-000000000003'::uuid,'inquiries.contacts.read','Read customer contact snapshots for in-scope inquiries.'),
      ('40000000-0000-4000-8000-000000000004'::uuid,'inquiries.assign_manager','Assign or replace inquiry managers.'),
      ('40000000-0000-4000-8000-000000000005'::uuid,'inquiries.assign_engineer','Assign or replace responsible engineers.'),
      ('40000000-0000-4000-8000-000000000006'::uuid,'inquiries.transition','Transition and manage the current-stage due date for in-scope inquiries.'),
      ('40000000-0000-4000-8000-000000000007'::uuid,'inquiries.comment','Read and append internal inquiry comments.'),
      ('40000000-0000-4000-8000-000000000008'::uuid,'inquiries.documents.read','Read source document metadata and security state.'),
      ('40000000-0000-4000-8000-000000000009'::uuid,'inquiries.documents.download','Download a CLEAN source document in scope when a scanner is operational.')
    ) AS v(id,code,description)
    LEFT JOIN public.permission p ON p.id=v.id;
  IF cardinality(approved_codes) IS DISTINCT FROM 14 OR registry_matches IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'STAFF_ROLE_AUDIT_COMPAT_REGISTRY_MISMATCH';
  END IF;

  SELECT pg_get_functiondef('public.audit_event_valid_r1_002(text,text,text,jsonb)'::regprocedure)
    INTO STRICT original_definition;
  SELECT pg_get_functiondef('public.audit_event_valid(text,text,text,jsonb)'::regprocedure)
    INTO STRICT wrapper_definition;
  -- This contiguous pair in the existing explicit array is earlier than the
  -- later ingestion, content, and CAT-03 extension anchors. Require exactly
  -- one occurrence and the actual un-repaired baseline; never replace by
  -- prefix or learn allowed values from arbitrary permission table rows.
  IF original_definition IS NULL OR
     (length(original_definition)-length(replace(original_definition,anchor,''))) IS DISTINCT FROM length(anchor) THEN
    RAISE EXCEPTION 'STAFF_ROLE_AUDIT_COMPAT_ANCHOR_MISMATCH';
  END IF;
  FOREACH code IN ARRAY approved_codes LOOP
    IF position(quote_literal(code) IN original_definition)>0 THEN
      RAISE EXCEPTION 'STAFF_ROLE_AUDIT_COMPAT_BASELINE_ALREADY_EXTENDED';
    END IF;
  END LOOP;

  -- A real validator parity witness in both retained and final wrapper. The
  -- audit UUID is only a pure JSON validation probe, not a row or a grant.
  FOREACH code IN ARRAY (approved_codes || control_codes || unknown_codes) LOOP
    expected := code=ANY(control_codes);
    FOR slot IN 1..2 LOOP
      probe := jsonb_build_object(
        'roleId','a0140000-0000-4000-8000-000000000001',
        'addedPermissions',CASE WHEN slot=1 THEN jsonb_build_array(code) ELSE '[]'::jsonb END,
        'removedPermissions',CASE WHEN slot=2 THEN jsonb_build_array(code) ELSE '[]'::jsonb END,
        'affectedUserCount',0);
      IF public.audit_event_valid_r1_002('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',probe) IS DISTINCT FROM expected OR
         public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',probe) IS DISTINCT FROM expected THEN
        RAISE EXCEPTION 'STAFF_ROLE_AUDIT_COMPAT_BASELINE_PROBE_FAILED';
      END IF;
    END LOOP;
  END LOOP;

  SELECT string_agg(quote_literal(value),',' ORDER BY ordinal)
    INTO quoted_codes FROM unnest(approved_codes) WITH ORDINALITY AS u(value,ordinal);
  extended_definition := replace(original_definition,anchor,anchor||','||quoted_codes);
  EXECUTE extended_definition;

  SELECT pg_get_functiondef('public.audit_event_valid_r1_002(text,text,text,jsonb)'::regprocedure)
    INTO STRICT installed_definition;
  SELECT pg_get_functiondef('public.audit_event_valid(text,text,text,jsonb)'::regprocedure)
    INTO STRICT installed_wrapper;
  IF installed_definition IS DISTINCT FROM extended_definition OR installed_wrapper IS DISTINCT FROM wrapper_definition THEN
    RAISE EXCEPTION 'STAFF_ROLE_AUDIT_COMPAT_DEFINITION_MISMATCH';
  END IF;

  FOREACH code IN ARRAY (approved_codes || control_codes || unknown_codes) LOOP
    expected := code=ANY(approved_codes || control_codes);
    FOR slot IN 1..2 LOOP
      probe := jsonb_build_object(
        'roleId','a0140000-0000-4000-8000-000000000001',
        'addedPermissions',CASE WHEN slot=1 THEN jsonb_build_array(code) ELSE '[]'::jsonb END,
        'removedPermissions',CASE WHEN slot=2 THEN jsonb_build_array(code) ELSE '[]'::jsonb END,
        'affectedUserCount',0);
      IF public.audit_event_valid_r1_002('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',probe) IS DISTINCT FROM expected OR
         public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',probe) IS DISTINCT FROM expected THEN
        RAISE EXCEPTION 'STAFF_ROLE_AUDIT_COMPAT_REPAIRED_PROBE_FAILED';
      END IF;
    END LOOP;
  END LOOP;
END;
$staff_role_audit_compat$;

COMMIT;
