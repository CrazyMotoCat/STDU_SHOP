-- CAT-03 Stage A. Expand-only: existing and new legacy rows unchanged; new
-- typed rows remain impossible until staged B after the compatible release.
BEGIN;
ALTER TABLE file_object ADD COLUMN purpose text NOT NULL DEFAULT 'LEGACY',
  ADD CONSTRAINT file_object_purpose_check CHECK (purpose IN ('LEGACY','CATALOG_DOCUMENT')),
  ADD CONSTRAINT file_object_cat03_floor_check CHECK (purpose = 'LEGACY'),
  ADD CONSTRAINT file_object_cat03_private_check CHECK (purpose <> 'CATALOG_DOCUMENT' OR visibility = 'PRIVATE');

CREATE FUNCTION cat03_file_object_purpose_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.purpose IS DISTINCT FROM OLD.purpose THEN
    RAISE EXCEPTION 'file purpose immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cat03_file_object_purpose_immutable BEFORE UPDATE OF purpose ON file_object
  FOR EACH ROW EXECUTE FUNCTION cat03_file_object_purpose_immutable();

-- Enforce exact purpose via immutable FileVersion root, not user supplied IDs.
CREATE FUNCTION cat03_legacy_file_binding_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'catalog_import_run' THEN
    v_id := NEW.source_file_version_id;
  ELSE
    v_id := NEW.file_version_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.file_version v JOIN public.file_object o ON o.id=v.file_object_id
                  WHERE v.id=v_id AND o.purpose='LEGACY') THEN
    RAISE EXCEPTION 'legacy file purpose required' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cat03_product_media_legacy BEFORE INSERT OR UPDATE ON product_media
  FOR EACH ROW EXECUTE FUNCTION cat03_legacy_file_binding_guard();
CREATE TRIGGER cat03_product_document_legacy BEFORE INSERT OR UPDATE ON product_document_version
  FOR EACH ROW EXECUTE FUNCTION cat03_legacy_file_binding_guard();
CREATE TRIGGER cat03_file_link_legacy BEFORE INSERT OR UPDATE ON file_link
  FOR EACH ROW EXECUTE FUNCTION cat03_legacy_file_binding_guard();
CREATE TRIGGER cat03_catalog_import_legacy BEFORE INSERT OR UPDATE ON catalog_import_run
  FOR EACH ROW EXECUTE FUNCTION cat03_legacy_file_binding_guard();
COMMIT;
