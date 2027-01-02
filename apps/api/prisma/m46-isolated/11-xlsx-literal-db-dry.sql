-- M4.6 sealed XLSX-LITERAL DB-bound synthetic DRY only. Separate from 01--10.
-- No processing grant, positive admission, CLEAN or original release.
BEGIN;
DO $$
BEGIN
 IF current_user<>'postgres' OR session_user<>'postgres'
    OR current_database()<>'stdu_m46_isolated'
    OR current_setting('stdu.m46_isolated',true) IS DISTINCT FROM 'reviewed-synthetic'
    OR to_regclass('m46.technical_event') IS NULL
    OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname LIKE 'stdu_m46_pdf_%' OR rolname LIKE 'stdu_m46_xlsx_%')
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname='m46' AND (c.relname LIKE 'pdf_dry_%' OR c.relname LIKE 'pdf_positive_%'
                OR c.relname LIKE 'pdf_extraction_%' OR c.relname LIKE 'pdf_technical_%' OR c.relname LIKE 'xlsx_dry_%'))
    OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
              WHERE n.nspname='m46' AND p.proname LIKE 'xlsx_dry_%')
    OR EXISTS(SELECT 1 FROM public.inquiry)
    OR EXISTS(SELECT 1 FROM public.inquiry_upload_intent)
    OR EXISTS(SELECT 1 FROM public.inquiry_source_document)
    OR EXISTS(SELECT 1 FROM public.inquiry_source_document_scan_job)
    OR EXISTS(SELECT 1 FROM m46.profile_proof)
    OR EXISTS(SELECT 1 FROM m46.processing_grant)
    OR EXISTS(SELECT 1 FROM m46.extraction_run)
    OR (SELECT count(*) FROM m46.fixture_corpus)<>3
    OR EXISTS(SELECT 1 FROM m46.fixture_corpus WHERE NOT enabled OR generation<>1
       OR (encode(sha,'hex'),size_bytes,profile) NOT IN (
       ('c1ca850f50bcf3f016a450d743ebe2b6817f4eac7175364231b8cb35f17acbb1',47,'CSV-ASCII-1'),
       ('7c99c9b3c0af4563cf2aede4a91c1d128863ac4b672fe20d85bafcafd0f6cdd2',40,'CSV-ASCII-1'),
       ('c4a67c11936a29aeb904cf3a32111096ab3d5766183dd040e20adfa09b208aec',34,'NEGATIVE-SCAN-1')))
 THEN RAISE EXCEPTION 'M46_XLSX_DRY_INSTALLATION_REFUSED'; END IF;
END $$;
CREATE ROLE stdu_m46_xlsx_dry_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stdu_m46_xlsx_dry_raw NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stdu_m46_xlsx_dry_verifier NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stdu_m46_xlsx_dry_monitor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public,m46 TO stdu_m46_xlsx_dry_owner;
GRANT USAGE ON SCHEMA m46 TO stdu_m46_xlsx_dry_raw,stdu_m46_xlsx_dry_verifier,stdu_m46_xlsx_dry_monitor;
GRANT SELECT ON public.inquiry_source_document_scan_job,public.inquiry_source_document,
 public.inquiry_upload_intent,m46.fixture_corpus TO stdu_m46_xlsx_dry_owner;
GRANT SELECT(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
 ON public.audit_event TO stdu_m46_xlsx_dry_owner;
GRANT SELECT(job_id,document_id) ON m46.profile_proof,m46.processing_grant TO stdu_m46_xlsx_dry_owner;
GRANT SELECT(document_id) ON m46.extraction_run TO stdu_m46_xlsx_dry_owner;
-- Column lock grants, not an authorization to change old safety/access states.
GRANT UPDATE(id) ON public.inquiry_source_document_scan_job,public.inquiry_source_document,
 public.inquiry_upload_intent TO stdu_m46_xlsx_dry_owner;
GRANT UPDATE(enabled) ON m46.fixture_corpus TO stdu_m46_xlsx_dry_owner;
GRANT EXECUTE ON FUNCTION public.inquiry_scan_claim(bytea,uuid),
 public.inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid)
 TO stdu_m46_xlsx_dry_owner;

CREATE TABLE m46.xlsx_dry_installation(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 installation_run uuid NOT NULL UNIQUE,
 mode text NOT NULL CHECK(mode IN ('GENUINE','CONTROLLED')),
 profile text NOT NULL DEFAULT 'XLSX-TEXT-1-LITERAL-1' CHECK(profile='XLSX-TEXT-1-LITERAL-1'),
 schema text NOT NULL DEFAULT 'm46-xlsx-literal-db-dry-installation-v1' CHECK(schema='m46-xlsx-literal-db-dry-installation-v1')
);
CREATE TABLE m46.xlsx_dry_corpus(
 fixture_id text PRIMARY KEY, sha bytea NOT NULL UNIQUE CHECK(octet_length(sha)=32),
 size_bytes bigint NOT NULL, members integer NOT NULL CHECK(members IN (6,7)),
 occurrences integer NOT NULL CHECK(occurrences=32), literal_bytes integer NOT NULL CHECK(literal_bytes IN (183,239)),
 manifest_sha bytea NOT NULL CHECK(octet_length(manifest_sha)=32),
 projection_sha bytea NOT NULL CHECK(octet_length(projection_sha)=32),
 occurrence_inventory_sha bytea NOT NULL CHECK(octet_length(occurrence_inventory_sha)=32),
 enabled boolean NOT NULL DEFAULT false, generation bigint NOT NULL DEFAULT 1 CHECK(generation BETWEEN 1 AND 9007199254740991),
 negative_profile text NOT NULL DEFAULT 'NEGATIVE-SCAN-1' CHECK(negative_profile='NEGATIVE-SCAN-1'),
 FOREIGN KEY(sha,size_bytes,negative_profile) REFERENCES m46.fixture_corpus(sha,size_bytes,profile) ON DELETE RESTRICT,
 CHECK((fixture_id='e2e07-store' AND size_bytes=4073 AND members=6 AND literal_bytes=183
  AND sha=decode('960f1c729e7ea3ec119eae8ea638cbd15c5a12165cc56eb75d4aa3c7e6c6633d','hex'))
 OR (fixture_id='e2e07-deflate' AND size_bytes=2209 AND members=7 AND literal_bytes=183
  AND sha=decode('6182c4b7a2ae54d1c5f7cecee2368bfad9178cf9d767ea8bec0032065954d258','hex'))
 OR (fixture_id='av-control' AND size_bytes=2280 AND members=7 AND literal_bytes=239
  AND sha=decode('e39eccfc992a0d8904599126ec93351d40cd1dfdb489b38b98883003cd83859f','hex')))
);
CREATE TABLE m46.xlsx_dry_expected_member(
 fixture_id text NOT NULL REFERENCES m46.xlsx_dry_corpus(fixture_id),
 index integer NOT NULL CHECK(index BETWEEN 0 AND 6), metadata jsonb NOT NULL,
 PRIMARY KEY(fixture_id,index),
 CHECK(jsonb_typeof(metadata)='object' AND metadata->'index'=to_jsonb(index))
);
CREATE UNIQUE INDEX xlsx_dry_member_path ON m46.xlsx_dry_expected_member(fixture_id,(metadata->>'path'));
CREATE TABLE m46.xlsx_dry_expected_occurrence(
 fixture_id text NOT NULL REFERENCES m46.xlsx_dry_corpus(fixture_id),
 ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32), metadata jsonb NOT NULL,
 PRIMARY KEY(fixture_id,ordinal),
 CHECK(jsonb_typeof(metadata)='object' AND metadata->'ordinal'=to_jsonb(ordinal))
);
CREATE UNIQUE INDEX xlsx_dry_occurrence_cell ON m46.xlsx_dry_expected_occurrence(fixture_id,(metadata->>'sheetPath'),(metadata->>'cell'));
-- Independent sealed source-recipe oracle (never scanner or runtime model output).
-- Only metadata/digests, NO projected literal values or original bodies.
INSERT INTO m46.fixture_corpus(sha,size_bytes,profile) VALUES
 (decode('960f1c729e7ea3ec119eae8ea638cbd15c5a12165cc56eb75d4aa3c7e6c6633d','hex'),4073,'NEGATIVE-SCAN-1'),
 (decode('6182c4b7a2ae54d1c5f7cecee2368bfad9178cf9d767ea8bec0032065954d258','hex'),2209,'NEGATIVE-SCAN-1'),
 (decode('e39eccfc992a0d8904599126ec93351d40cd1dfdb489b38b98883003cd83859f','hex'),2280,'NEGATIVE-SCAN-1');
INSERT INTO m46.xlsx_dry_corpus(fixture_id,sha,size_bytes,members,occurrences,literal_bytes,manifest_sha,projection_sha,occurrence_inventory_sha) VALUES
 ('e2e07-store',decode('960f1c729e7ea3ec119eae8ea638cbd15c5a12165cc56eb75d4aa3c7e6c6633d','hex'),4073,6,32,183,decode('488aecfe1ac3cb8e639de51a90b8b9a5e3eeb8591b81f6b7f779411b5d221f2d','hex'),decode('595cd4c98436b69d175ad1849c80ca7fc080689fa63b0915fb3c0786c884d309','hex'),decode('72c5bc2bca8e35bedf0c9c72663c656af20263588b3a0918301edbe8c3f632e5','hex')),
 ('e2e07-deflate',decode('6182c4b7a2ae54d1c5f7cecee2368bfad9178cf9d767ea8bec0032065954d258','hex'),2209,7,32,183,decode('0c50307c85c8cbf2c6cb4b568830790deda04bab79939ae78dc1b28db80c9af2','hex'),decode('dac04ef30127b686e09703bc6865cac161de7db39db54c1134beff19a37e7640','hex'),decode('d614958e07ad8e1ac08e8d238778e286531e108bc62e27161acdc89fb5c294e6','hex')),
 ('av-control',decode('e39eccfc992a0d8904599126ec93351d40cd1dfdb489b38b98883003cd83859f','hex'),2280,7,32,239,decode('e0f8fcd6992406e8bf04533175fd9c3426b01a966c6c15e13d73e88c88f7eae2','hex'),decode('4357a0f4eafacdded81d081fcc7c7168115e90db0b6816bee9fa44b3bbdcd543','hex'),decode('4667b9bf3d6fcc66c4489c200e049edb475436c0190785d0e8e7fadb8afd4de6','hex'));
INSERT INTO m46.xlsx_dry_expected_member(fixture_id,index,metadata) VALUES
 ('e2e07-store',0,'{"centralOffset":3656,"crc32":"07407dd6","dataOffset":49,"decodedSha256":"de280c0355d31e35123e1214d82a70f69a7f5f83122918a5889cfe0b1e48b9a1","decodedSize":582,"index":0,"localOffset":0,"method":0,"mime":"application/xml","packedSha256":"de280c0355d31e35123e1214d82a70f69a7f5f83122918a5889cfe0b1e48b9a1","packedSize":582,"path":"[Content_Types].xml","role":"content-types"}'::jsonb),
 ('e2e07-store',1,'{"centralOffset":3721,"crc32":"72865bfe","dataOffset":672,"decodedSha256":"fc5715a86467973c771fed6cf49203ed48734dcbd0f24088be6bbb6e290cd7b5","decodedSize":240,"index":1,"localOffset":631,"method":0,"mime":"application/vnd.openxmlformats-package.relationships+xml","packedSha256":"fc5715a86467973c771fed6cf49203ed48734dcbd0f24088be6bbb6e290cd7b5","packedSize":240,"path":"_rels/.rels","role":"root-relationships"}'::jsonb),
 ('e2e07-store',2,'{"centralOffset":3778,"crc32":"50e60678","dataOffset":957,"decodedSha256":"fe31f4851563ed9697d880d905f4305be45bdf58e848ecdd5328c1938ec2f00f","decodedSize":276,"index":2,"localOffset":912,"method":0,"mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml","packedSha256":"fe31f4851563ed9697d880d905f4305be45bdf58e848ecdd5328c1938ec2f00f","packedSize":276,"path":"xl/workbook.xml","role":"workbook"}'::jsonb),
 ('e2e07-store',3,'{"centralOffset":3839,"crc32":"751af0c0","dataOffset":1289,"decodedSha256":"4ba410c248f448feaa0db1d20ab1026d13625101996636af24ac6d9333ca6995","decodedSize":382,"index":3,"localOffset":1233,"method":0,"mime":"application/vnd.openxmlformats-package.relationships+xml","packedSha256":"4ba410c248f448feaa0db1d20ab1026d13625101996636af24ac6d9333ca6995","packedSize":382,"path":"xl/_rels/workbook.xml.rels","role":"workbook-relationships"}'::jsonb),
 ('e2e07-store',4,'{"centralOffset":3911,"crc32":"767f89d6","dataOffset":1725,"decodedSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","decodedSize":691,"index":4,"localOffset":1671,"method":0,"mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml","packedSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","packedSize":691,"path":"xl/worksheets/sheet1.xml","role":"worksheet"}'::jsonb),
 ('e2e07-store',5,'{"centralOffset":3981,"crc32":"7b984fba","dataOffset":2470,"decodedSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","decodedSize":1186,"index":5,"localOffset":2416,"method":0,"mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml","packedSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","packedSize":1186,"path":"xl/worksheets/sheet2.xml","role":"worksheet"}'::jsonb),
 ('e2e07-deflate',0,'{"centralOffset":1726,"crc32":"912a1456","dataOffset":49,"decodedSha256":"062df7c0dca338bc741b1bd110cc288c8fbda00ddcfdc08674b20c34a928cef0","decodedSize":718,"index":0,"localOffset":0,"method":8,"mime":"application/xml","packedSha256":"ce39f8d10e9ceb791403abd7c533a53d0e0ba8b71dc7fe622acac82b789ae3f5","packedSize":230,"path":"[Content_Types].xml","role":"content-types"}'::jsonb),
 ('e2e07-deflate',1,'{"centralOffset":1791,"crc32":"72865bfe","dataOffset":320,"decodedSha256":"fc5715a86467973c771fed6cf49203ed48734dcbd0f24088be6bbb6e290cd7b5","decodedSize":240,"index":1,"localOffset":279,"method":8,"mime":"application/vnd.openxmlformats-package.relationships+xml","packedSha256":"e6825a007898e527333fb2398718ff345f0b4ae451b0e0347849b109673b7646","packedSize":138,"path":"_rels/.rels","role":"root-relationships"}'::jsonb),
 ('e2e07-deflate',2,'{"centralOffset":1848,"crc32":"50e60678","dataOffset":503,"decodedSha256":"fe31f4851563ed9697d880d905f4305be45bdf58e848ecdd5328c1938ec2f00f","decodedSize":276,"index":2,"localOffset":458,"method":8,"mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml","packedSha256":"e23faa43a9254a9e03753e65cf861fed163650ac5e102f9945d7d8fd40331da7","packedSize":159,"path":"xl/workbook.xml","role":"workbook"}'::jsonb),
 ('e2e07-deflate',3,'{"centralOffset":1909,"crc32":"9d446afc","dataOffset":718,"decodedSha256":"ff7dcfafc08f37538c95d0753d7b2a53df99582f691b903311d33278e89db0c8","decodedSize":523,"index":3,"localOffset":662,"method":8,"mime":"application/vnd.openxmlformats-package.relationships+xml","packedSha256":"ce0b24ff036e47d917cdb513341a9e9e071af02a7008052cd216c4008603e29f","packedSize":169,"path":"xl/_rels/workbook.xml.rels","role":"workbook-relationships"}'::jsonb),
 ('e2e07-deflate',4,'{"centralOffset":1981,"crc32":"b27311f4","dataOffset":941,"decodedSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","decodedSize":651,"index":4,"localOffset":887,"method":8,"mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml","packedSha256":"ef7fe0e7e85f50c93955886fe13b2488931c30895d7be18b64a664afa76047dd","packedSize":239,"path":"xl/worksheets/sheet1.xml","role":"worksheet"}'::jsonb),
 ('e2e07-deflate',5,'{"centralOffset":2051,"crc32":"f06ab85d","dataOffset":1234,"decodedSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","decodedSize":1108,"index":5,"localOffset":1180,"method":8,"mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml","packedSha256":"bfb2b9679b25b9c2cb1fc9f9f442ec9578f73dd9ea06884739e9c6a5488e9971","packedSize":328,"path":"xl/worksheets/sheet2.xml","role":"worksheet"}'::jsonb),
 ('e2e07-deflate',6,'{"centralOffset":2121,"crc32":"ba300292","dataOffset":1612,"decodedSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","decodedSize":143,"index":6,"localOffset":1562,"method":8,"mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml","packedSha256":"121c343e164c4146795c5a18e2e9c114a42bf046a98c413cbe53250736851e5c","packedSize":114,"path":"xl/sharedStrings.xml","role":"shared-strings"}'::jsonb),
 ('av-control',0,'{"centralOffset":1797,"crc32":"912a1456","dataOffset":49,"decodedSha256":"062df7c0dca338bc741b1bd110cc288c8fbda00ddcfdc08674b20c34a928cef0","decodedSize":718,"index":0,"localOffset":0,"method":8,"mime":"application/xml","packedSha256":"ce39f8d10e9ceb791403abd7c533a53d0e0ba8b71dc7fe622acac82b789ae3f5","packedSize":230,"path":"[Content_Types].xml","role":"content-types"}'::jsonb),
 ('av-control',1,'{"centralOffset":1862,"crc32":"72865bfe","dataOffset":320,"decodedSha256":"fc5715a86467973c771fed6cf49203ed48734dcbd0f24088be6bbb6e290cd7b5","decodedSize":240,"index":1,"localOffset":279,"method":8,"mime":"application/vnd.openxmlformats-package.relationships+xml","packedSha256":"e6825a007898e527333fb2398718ff345f0b4ae451b0e0347849b109673b7646","packedSize":138,"path":"_rels/.rels","role":"root-relationships"}'::jsonb),
 ('av-control',2,'{"centralOffset":1919,"crc32":"50e60678","dataOffset":503,"decodedSha256":"fe31f4851563ed9697d880d905f4305be45bdf58e848ecdd5328c1938ec2f00f","decodedSize":276,"index":2,"localOffset":458,"method":8,"mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml","packedSha256":"e23faa43a9254a9e03753e65cf861fed163650ac5e102f9945d7d8fd40331da7","packedSize":159,"path":"xl/workbook.xml","role":"workbook"}'::jsonb),
 ('av-control',3,'{"centralOffset":1980,"crc32":"9d446afc","dataOffset":718,"decodedSha256":"ff7dcfafc08f37538c95d0753d7b2a53df99582f691b903311d33278e89db0c8","decodedSize":523,"index":3,"localOffset":662,"method":8,"mime":"application/vnd.openxmlformats-package.relationships+xml","packedSha256":"ce0b24ff036e47d917cdb513341a9e9e071af02a7008052cd216c4008603e29f","packedSize":169,"path":"xl/_rels/workbook.xml.rels","role":"workbook-relationships"}'::jsonb),
 ('av-control',4,'{"centralOffset":2052,"crc32":"b27311f4","dataOffset":941,"decodedSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","decodedSize":651,"index":4,"localOffset":887,"method":8,"mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml","packedSha256":"ef7fe0e7e85f50c93955886fe13b2488931c30895d7be18b64a664afa76047dd","packedSize":239,"path":"xl/worksheets/sheet1.xml","role":"worksheet"}'::jsonb),
 ('av-control',5,'{"centralOffset":2122,"crc32":"5ab63b6c","dataOffset":1234,"decodedSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","decodedSize":1164,"index":5,"localOffset":1180,"method":8,"mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml","packedSha256":"8140aada5cf3256058aa7bf453181cf2afd4f14a67c4146365fc71e05090741a","packedSize":399,"path":"xl/worksheets/sheet2.xml","role":"worksheet"}'::jsonb),
 ('av-control',6,'{"centralOffset":2192,"crc32":"ba300292","dataOffset":1683,"decodedSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","decodedSize":143,"index":6,"localOffset":1633,"method":8,"mime":"application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml","packedSha256":"121c343e164c4146795c5a18e2e9c114a42bf046a98c413cbe53250736851e5c","packedSize":114,"path":"xl/sharedStrings.xml","role":"shared-strings"}'::jsonb);
INSERT INTO m46.xlsx_dry_expected_occurrence(fixture_id,ordinal,metadata) VALUES
 ('e2e07-store',1,'{"cell":"A1","cellEnd":147,"cellStart":99,"kind":"inline","literalEnd":134,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","literalSha256":"82a3537ff0dbce7eec35d69edc3a189ee6f17d82f353a553f9aa96cb0be3ce89","literalSize":4,"literalStart":130,"ordinal":1,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":134,"tokenStart":130,"worksheetMemberIndex":4,"worksheetMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce"}'::jsonb),
 ('e2e07-store',2,'{"cell":"B1","cellEnd":194,"cellStart":147,"kind":"inline","literalEnd":181,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","literalSha256":"bc7b047a694516575d0e5e3bcf9dac08b21153554d27465116f40ee55eaf0b53","literalSize":3,"literalStart":178,"ordinal":2,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":181,"tokenStart":178,"worksheetMemberIndex":4,"worksheetMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce"}'::jsonb),
 ('e2e07-store',3,'{"cell":"C1","cellEnd":242,"cellStart":194,"kind":"inline","literalEnd":229,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","literalSha256":"385cfdbc00ec32031699460779c15099b2bba3cad0e440fffb08e10df0acb9e1","literalSize":4,"literalStart":225,"ordinal":3,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":229,"tokenStart":225,"worksheetMemberIndex":4,"worksheetMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce"}'::jsonb),
 ('e2e07-store',4,'{"cell":"D1","cellEnd":294,"cellStart":242,"kind":"inline","literalEnd":281,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","literalSha256":"1a7b308d8df661bad4338cb6acfa57891ac9d97b434d315b993214248ca3ddb2","literalSize":8,"literalStart":273,"ordinal":4,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":281,"tokenStart":273,"worksheetMemberIndex":4,"worksheetMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce"}'::jsonb),
 ('e2e07-store',5,'{"cell":"E1","cellEnd":343,"cellStart":294,"kind":"inline","literalEnd":330,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","literalSha256":"ab5aa97074c454a0632057e704220d9a6678fbf773a0a5806fc09b8173b07309","literalSize":5,"literalStart":325,"ordinal":5,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":330,"tokenStart":325,"worksheetMemberIndex":4,"worksheetMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce"}'::jsonb),
 ('e2e07-store',6,'{"cell":"A4","cellEnd":420,"cellStart":360,"kind":"inline","literalEnd":407,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","literalSha256":"71e402c852dba53eea93cb2bdc2e745af0bfc337dbd591a925518c4fec6a066d","literalSize":16,"literalStart":391,"ordinal":6,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":407,"tokenStart":391,"worksheetMemberIndex":4,"worksheetMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce"}'::jsonb),
 ('e2e07-store',7,'{"cell":"A6","cellEnd":486,"cellStart":437,"kind":"inline","literalEnd":473,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","literalSha256":"c226b0485361a7d12f677de5fd6d094fce775723bed9f5cb44000056b45636fc","literalSize":5,"literalStart":468,"ordinal":7,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":473,"tokenStart":468,"worksheetMemberIndex":4,"worksheetMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce"}'::jsonb),
 ('e2e07-store',8,'{"cell":"B6","cellEnd":535,"cellStart":486,"kind":"inline","literalEnd":522,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","literalSha256":"9fc68c1275e804795dda497cb56537d340d04205a4abfdb753c3db814bdef0fc","literalSize":5,"literalStart":517,"ordinal":8,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":522,"tokenStart":517,"worksheetMemberIndex":4,"worksheetMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce"}'::jsonb),
 ('e2e07-store',9,'{"cell":"C6","cellEnd":582,"cellStart":535,"kind":"inline","literalEnd":569,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":566,"ordinal":9,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":569,"tokenStart":566,"worksheetMemberIndex":4,"worksheetMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce"}'::jsonb),
 ('e2e07-store',10,'{"cell":"D6","cellEnd":614,"cellStart":582,"kind":"number","literalEnd":606,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","literalSha256":"e2718d14114d8c717b76012e4af706485df44c9d684f01803db959a2edf870ec","literalSize":5,"literalStart":601,"ordinal":10,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":606,"tokenStart":601,"worksheetMemberIndex":4,"worksheetMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce"}'::jsonb),
 ('e2e07-store',11,'{"cell":"E6","cellEnd":661,"cellStart":614,"kind":"inline","literalEnd":648,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce","literalSha256":"da4270e3735a3418c9d462af2e17d045132dede43df058e85b1f0399fcf96f1b","literalSize":3,"literalStart":645,"ordinal":11,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":648,"tokenStart":645,"worksheetMemberIndex":4,"worksheetMemberSha256":"41ff67aeb682db3311c7bdc5be2bffb65344bb9eba129c9eea5eb519d8dc2bce"}'::jsonb),
 ('e2e07-store',12,'{"cell":"A2","cellEnd":147,"cellStart":99,"kind":"inline","literalEnd":134,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"82a3537ff0dbce7eec35d69edc3a189ee6f17d82f353a553f9aa96cb0be3ce89","literalSize":4,"literalStart":130,"ordinal":12,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":134,"tokenStart":130,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',13,'{"cell":"B2","cellEnd":194,"cellStart":147,"kind":"inline","literalEnd":181,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"bc7b047a694516575d0e5e3bcf9dac08b21153554d27465116f40ee55eaf0b53","literalSize":3,"literalStart":178,"ordinal":13,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":181,"tokenStart":178,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',14,'{"cell":"C2","cellEnd":242,"cellStart":194,"kind":"inline","literalEnd":229,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"385cfdbc00ec32031699460779c15099b2bba3cad0e440fffb08e10df0acb9e1","literalSize":4,"literalStart":225,"ordinal":14,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":229,"tokenStart":225,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',15,'{"cell":"D2","cellEnd":294,"cellStart":242,"kind":"inline","literalEnd":281,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"1a7b308d8df661bad4338cb6acfa57891ac9d97b434d315b993214248ca3ddb2","literalSize":8,"literalStart":273,"ordinal":15,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":281,"tokenStart":273,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',16,'{"cell":"E2","cellEnd":343,"cellStart":294,"kind":"inline","literalEnd":330,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"ab5aa97074c454a0632057e704220d9a6678fbf773a0a5806fc09b8173b07309","literalSize":5,"literalStart":325,"ordinal":16,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":330,"tokenStart":325,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',17,'{"cell":"A7","cellEnd":420,"cellStart":360,"kind":"inline","literalEnd":407,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"f1cbe34498657fada6134b45a05b104c16aba720082fbe02a6ff6a1611b1cfa2","literalSize":16,"literalStart":391,"ordinal":17,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":407,"tokenStart":391,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',18,'{"cell":"A9","cellEnd":486,"cellStart":437,"kind":"inline","literalEnd":473,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"c226b0485361a7d12f677de5fd6d094fce775723bed9f5cb44000056b45636fc","literalSize":5,"literalStart":468,"ordinal":18,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":473,"tokenStart":468,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',19,'{"cell":"B9","cellEnd":535,"cellStart":486,"kind":"inline","literalEnd":522,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"9fc68c1275e804795dda497cb56537d340d04205a4abfdb753c3db814bdef0fc","literalSize":5,"literalStart":517,"ordinal":19,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":522,"tokenStart":517,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',20,'{"cell":"C9","cellEnd":582,"cellStart":535,"kind":"inline","literalEnd":569,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":566,"ordinal":20,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":569,"tokenStart":566,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',21,'{"cell":"D9","cellEnd":607,"cellStart":582,"kind":"number","literalEnd":599,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"4cc23abdbdc20da8971c8095778646615d4de843efa5530776cd04f64e692aba","literalSize":4,"literalStart":595,"ordinal":21,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":599,"tokenStart":595,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',22,'{"cell":"E9","cellEnd":654,"cellStart":607,"kind":"inline","literalEnd":641,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"da4270e3735a3418c9d462af2e17d045132dede43df058e85b1f0399fcf96f1b","literalSize":3,"literalStart":638,"ordinal":22,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":641,"tokenStart":638,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',23,'{"cell":"A13","cellEnd":724,"cellStart":672,"kind":"inline","literalEnd":711,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"b764cdc0eab7137467211272fa539f1260d1bf2e71bcf6ff3bdc960f5c16aa14","literalSize":7,"literalStart":704,"ordinal":23,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":711,"tokenStart":704,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',24,'{"cell":"B13","cellEnd":778,"cellStart":724,"kind":"inline","literalEnd":765,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"f70dc07ce54c88725e6a3358a6340385f6886203b6e706633950c9e276b834f0","literalSize":9,"literalStart":756,"ordinal":24,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":765,"tokenStart":756,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',25,'{"cell":"C13","cellEnd":826,"cellStart":778,"kind":"inline","literalEnd":813,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":810,"ordinal":25,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":813,"tokenStart":810,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',26,'{"cell":"D13","cellEnd":849,"cellStart":826,"kind":"number","literalEnd":841,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b","literalSize":1,"literalStart":840,"ordinal":26,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":841,"tokenStart":840,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',27,'{"cell":"E13","cellEnd":906,"cellStart":849,"kind":"inline","literalEnd":893,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"3a47883dbd01b654570867fed66cd77cad7f2561f277ce1d345d176699b327f4","literalSize":12,"literalStart":881,"ordinal":27,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":893,"tokenStart":881,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',28,'{"cell":"A20","cellEnd":978,"cellStart":924,"kind":"inline","literalEnd":965,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"70a8b6912f2ef82fd38f1658b8533a40d079abde48449368ad17d26f3f3fa589","literalSize":9,"literalStart":956,"ordinal":28,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":965,"tokenStart":956,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',29,'{"cell":"B20","cellEnd":1028,"cellStart":978,"kind":"inline","literalEnd":1015,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"67e9cb12f7c936006314256240f14784285e8122825e36252d325973918fe348","literalSize":5,"literalStart":1010,"ordinal":29,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":1015,"tokenStart":1010,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',30,'{"cell":"C20","cellEnd":1076,"cellStart":1028,"kind":"inline","literalEnd":1063,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":1060,"ordinal":30,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":1063,"tokenStart":1060,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',31,'{"cell":"D20","cellEnd":1099,"cellStart":1076,"kind":"number","literalEnd":1091,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b","literalSize":1,"literalStart":1090,"ordinal":31,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":1091,"tokenStart":1090,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-store',32,'{"cell":"E20","cellEnd":1156,"cellStart":1099,"kind":"inline","literalEnd":1143,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10","literalSha256":"3a47883dbd01b654570867fed66cd77cad7f2561f277ce1d345d176699b327f4","literalSize":12,"literalStart":1131,"ordinal":32,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":1143,"tokenStart":1131,"worksheetMemberIndex":5,"worksheetMemberSha256":"a9292a5ae1d180fba65bc256a9b951b06f411fc12053376bf5706a6bf2eede10"}'::jsonb),
 ('e2e07-deflate',1,'{"cell":"A1","cellEnd":147,"cellStart":99,"kind":"inline","literalEnd":134,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"82a3537ff0dbce7eec35d69edc3a189ee6f17d82f353a553f9aa96cb0be3ce89","literalSize":4,"literalStart":130,"ordinal":1,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":134,"tokenStart":130,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('e2e07-deflate',2,'{"cell":"B1","cellEnd":194,"cellStart":147,"kind":"inline","literalEnd":181,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"bc7b047a694516575d0e5e3bcf9dac08b21153554d27465116f40ee55eaf0b53","literalSize":3,"literalStart":178,"ordinal":2,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":181,"tokenStart":178,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('e2e07-deflate',3,'{"cell":"C1","cellEnd":242,"cellStart":194,"kind":"inline","literalEnd":229,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"385cfdbc00ec32031699460779c15099b2bba3cad0e440fffb08e10df0acb9e1","literalSize":4,"literalStart":225,"ordinal":3,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":229,"tokenStart":225,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('e2e07-deflate',4,'{"cell":"D1","cellEnd":294,"cellStart":242,"kind":"inline","literalEnd":281,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"1a7b308d8df661bad4338cb6acfa57891ac9d97b434d315b993214248ca3ddb2","literalSize":8,"literalStart":273,"ordinal":4,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":281,"tokenStart":273,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('e2e07-deflate',5,'{"cell":"E1","cellEnd":343,"cellStart":294,"kind":"inline","literalEnd":330,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"ab5aa97074c454a0632057e704220d9a6678fbf773a0a5806fc09b8173b07309","literalSize":5,"literalStart":325,"ordinal":5,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":330,"tokenStart":325,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('e2e07-deflate',6,'{"cell":"A4","cellEnd":420,"cellStart":360,"kind":"inline","literalEnd":407,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"71e402c852dba53eea93cb2bdc2e745af0bfc337dbd591a925518c4fec6a066d","literalSize":16,"literalStart":391,"ordinal":6,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":407,"tokenStart":391,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('e2e07-deflate',7,'{"cell":"A6","cellEnd":486,"cellStart":437,"kind":"inline","literalEnd":473,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"c226b0485361a7d12f677de5fd6d094fce775723bed9f5cb44000056b45636fc","literalSize":5,"literalStart":468,"ordinal":7,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":473,"tokenStart":468,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('e2e07-deflate',8,'{"cell":"B6","cellEnd":514,"cellStart":486,"kind":"shared","literalEnd":109,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"9fc68c1275e804795dda497cb56537d340d04205a4abfdb753c3db814bdef0fc","literalSize":5,"literalStart":104,"ordinal":8,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":506,"tokenStart":505,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('e2e07-deflate',9,'{"cell":"C6","cellEnd":542,"cellStart":514,"kind":"shared","literalEnd":128,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":125,"ordinal":9,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":534,"tokenStart":533,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('e2e07-deflate',10,'{"cell":"D6","cellEnd":574,"cellStart":542,"kind":"number","literalEnd":566,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"e2718d14114d8c717b76012e4af706485df44c9d684f01803db959a2edf870ec","literalSize":5,"literalStart":561,"ordinal":10,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":566,"tokenStart":561,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('e2e07-deflate',11,'{"cell":"E6","cellEnd":621,"cellStart":574,"kind":"inline","literalEnd":608,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"da4270e3735a3418c9d462af2e17d045132dede43df058e85b1f0399fcf96f1b","literalSize":3,"literalStart":605,"ordinal":11,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":608,"tokenStart":605,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('e2e07-deflate',12,'{"cell":"A2","cellEnd":147,"cellStart":99,"kind":"inline","literalEnd":134,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"82a3537ff0dbce7eec35d69edc3a189ee6f17d82f353a553f9aa96cb0be3ce89","literalSize":4,"literalStart":130,"ordinal":12,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":134,"tokenStart":130,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',13,'{"cell":"B2","cellEnd":194,"cellStart":147,"kind":"inline","literalEnd":181,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"bc7b047a694516575d0e5e3bcf9dac08b21153554d27465116f40ee55eaf0b53","literalSize":3,"literalStart":178,"ordinal":13,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":181,"tokenStart":178,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',14,'{"cell":"C2","cellEnd":242,"cellStart":194,"kind":"inline","literalEnd":229,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"385cfdbc00ec32031699460779c15099b2bba3cad0e440fffb08e10df0acb9e1","literalSize":4,"literalStart":225,"ordinal":14,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":229,"tokenStart":225,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',15,'{"cell":"D2","cellEnd":294,"cellStart":242,"kind":"inline","literalEnd":281,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"1a7b308d8df661bad4338cb6acfa57891ac9d97b434d315b993214248ca3ddb2","literalSize":8,"literalStart":273,"ordinal":15,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":281,"tokenStart":273,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',16,'{"cell":"E2","cellEnd":343,"cellStart":294,"kind":"inline","literalEnd":330,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"ab5aa97074c454a0632057e704220d9a6678fbf773a0a5806fc09b8173b07309","literalSize":5,"literalStart":325,"ordinal":16,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":330,"tokenStart":325,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',17,'{"cell":"A7","cellEnd":420,"cellStart":360,"kind":"inline","literalEnd":407,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"f1cbe34498657fada6134b45a05b104c16aba720082fbe02a6ff6a1611b1cfa2","literalSize":16,"literalStart":391,"ordinal":17,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":407,"tokenStart":391,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',18,'{"cell":"A9","cellEnd":486,"cellStart":437,"kind":"inline","literalEnd":473,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"c226b0485361a7d12f677de5fd6d094fce775723bed9f5cb44000056b45636fc","literalSize":5,"literalStart":468,"ordinal":18,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":473,"tokenStart":468,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',19,'{"cell":"B9","cellEnd":514,"cellStart":486,"kind":"shared","literalEnd":109,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"9fc68c1275e804795dda497cb56537d340d04205a4abfdb753c3db814bdef0fc","literalSize":5,"literalStart":104,"ordinal":19,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":506,"tokenStart":505,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',20,'{"cell":"C9","cellEnd":542,"cellStart":514,"kind":"shared","literalEnd":128,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":125,"ordinal":20,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":534,"tokenStart":533,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',21,'{"cell":"D9","cellEnd":567,"cellStart":542,"kind":"number","literalEnd":559,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"4cc23abdbdc20da8971c8095778646615d4de843efa5530776cd04f64e692aba","literalSize":4,"literalStart":555,"ordinal":21,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":559,"tokenStart":555,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',22,'{"cell":"E9","cellEnd":614,"cellStart":567,"kind":"inline","literalEnd":601,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"da4270e3735a3418c9d462af2e17d045132dede43df058e85b1f0399fcf96f1b","literalSize":3,"literalStart":598,"ordinal":22,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":601,"tokenStart":598,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',23,'{"cell":"A13","cellEnd":684,"cellStart":632,"kind":"inline","literalEnd":671,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"b764cdc0eab7137467211272fa539f1260d1bf2e71bcf6ff3bdc960f5c16aa14","literalSize":7,"literalStart":664,"ordinal":23,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":671,"tokenStart":664,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',24,'{"cell":"B13","cellEnd":738,"cellStart":684,"kind":"inline","literalEnd":725,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"f70dc07ce54c88725e6a3358a6340385f6886203b6e706633950c9e276b834f0","literalSize":9,"literalStart":716,"ordinal":24,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":725,"tokenStart":716,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',25,'{"cell":"C13","cellEnd":767,"cellStart":738,"kind":"shared","literalEnd":128,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":125,"ordinal":25,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":759,"tokenStart":758,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',26,'{"cell":"D13","cellEnd":790,"cellStart":767,"kind":"number","literalEnd":782,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b","literalSize":1,"literalStart":781,"ordinal":26,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":782,"tokenStart":781,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',27,'{"cell":"E13","cellEnd":847,"cellStart":790,"kind":"inline","literalEnd":834,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"3a47883dbd01b654570867fed66cd77cad7f2561f277ce1d345d176699b327f4","literalSize":12,"literalStart":822,"ordinal":27,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":834,"tokenStart":822,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',28,'{"cell":"A20","cellEnd":919,"cellStart":865,"kind":"inline","literalEnd":906,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"70a8b6912f2ef82fd38f1658b8533a40d079abde48449368ad17d26f3f3fa589","literalSize":9,"literalStart":897,"ordinal":28,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":906,"tokenStart":897,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',29,'{"cell":"B20","cellEnd":969,"cellStart":919,"kind":"inline","literalEnd":956,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"67e9cb12f7c936006314256240f14784285e8122825e36252d325973918fe348","literalSize":5,"literalStart":951,"ordinal":29,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":956,"tokenStart":951,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',30,'{"cell":"C20","cellEnd":998,"cellStart":969,"kind":"shared","literalEnd":128,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":125,"ordinal":30,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":990,"tokenStart":989,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',31,'{"cell":"D20","cellEnd":1021,"cellStart":998,"kind":"number","literalEnd":1013,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b","literalSize":1,"literalStart":1012,"ordinal":31,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":1013,"tokenStart":1012,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('e2e07-deflate',32,'{"cell":"E20","cellEnd":1078,"cellStart":1021,"kind":"inline","literalEnd":1065,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf","literalSha256":"3a47883dbd01b654570867fed66cd77cad7f2561f277ce1d345d176699b327f4","literalSize":12,"literalStart":1053,"ordinal":32,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":1065,"tokenStart":1053,"worksheetMemberIndex":5,"worksheetMemberSha256":"f1af3b5166781b8075efe4f5baa9ba593bc1dbaebb8f3ddc67bc181e63498fcf"}'::jsonb),
 ('av-control',1,'{"cell":"A1","cellEnd":147,"cellStart":99,"kind":"inline","literalEnd":134,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"82a3537ff0dbce7eec35d69edc3a189ee6f17d82f353a553f9aa96cb0be3ce89","literalSize":4,"literalStart":130,"ordinal":1,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":134,"tokenStart":130,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('av-control',2,'{"cell":"B1","cellEnd":194,"cellStart":147,"kind":"inline","literalEnd":181,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"bc7b047a694516575d0e5e3bcf9dac08b21153554d27465116f40ee55eaf0b53","literalSize":3,"literalStart":178,"ordinal":2,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":181,"tokenStart":178,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('av-control',3,'{"cell":"C1","cellEnd":242,"cellStart":194,"kind":"inline","literalEnd":229,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"385cfdbc00ec32031699460779c15099b2bba3cad0e440fffb08e10df0acb9e1","literalSize":4,"literalStart":225,"ordinal":3,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":229,"tokenStart":225,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('av-control',4,'{"cell":"D1","cellEnd":294,"cellStart":242,"kind":"inline","literalEnd":281,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"1a7b308d8df661bad4338cb6acfa57891ac9d97b434d315b993214248ca3ddb2","literalSize":8,"literalStart":273,"ordinal":4,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":281,"tokenStart":273,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('av-control',5,'{"cell":"E1","cellEnd":343,"cellStart":294,"kind":"inline","literalEnd":330,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"ab5aa97074c454a0632057e704220d9a6678fbf773a0a5806fc09b8173b07309","literalSize":5,"literalStart":325,"ordinal":5,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":330,"tokenStart":325,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('av-control',6,'{"cell":"A4","cellEnd":420,"cellStart":360,"kind":"inline","literalEnd":407,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"71e402c852dba53eea93cb2bdc2e745af0bfc337dbd591a925518c4fec6a066d","literalSize":16,"literalStart":391,"ordinal":6,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":407,"tokenStart":391,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('av-control',7,'{"cell":"A6","cellEnd":486,"cellStart":437,"kind":"inline","literalEnd":473,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"c226b0485361a7d12f677de5fd6d094fce775723bed9f5cb44000056b45636fc","literalSize":5,"literalStart":468,"ordinal":7,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":473,"tokenStart":468,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('av-control',8,'{"cell":"B6","cellEnd":514,"cellStart":486,"kind":"shared","literalEnd":109,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"9fc68c1275e804795dda497cb56537d340d04205a4abfdb753c3db814bdef0fc","literalSize":5,"literalStart":104,"ordinal":8,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":506,"tokenStart":505,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('av-control',9,'{"cell":"C6","cellEnd":542,"cellStart":514,"kind":"shared","literalEnd":128,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":125,"ordinal":9,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":534,"tokenStart":533,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('av-control',10,'{"cell":"D6","cellEnd":574,"cellStart":542,"kind":"number","literalEnd":566,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"e2718d14114d8c717b76012e4af706485df44c9d684f01803db959a2edf870ec","literalSize":5,"literalStart":561,"ordinal":10,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":566,"tokenStart":561,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('av-control',11,'{"cell":"E6","cellEnd":621,"cellStart":574,"kind":"inline","literalEnd":608,"literalMemberIndex":4,"literalMemberPath":"xl/worksheets/sheet1.xml","literalMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f","literalSha256":"da4270e3735a3418c9d462af2e17d045132dede43df058e85b1f0399fcf96f1b","literalSize":3,"literalStart":605,"ordinal":11,"sheetId":1,"sheetPath":"xl/worksheets/sheet1.xml","tokenEnd":608,"tokenStart":605,"worksheetMemberIndex":4,"worksheetMemberSha256":"98cc0123a05f50d453fe07320f702c3b641f20c89460b86522695125ade2a65f"}'::jsonb),
 ('av-control',12,'{"cell":"A2","cellEnd":147,"cellStart":99,"kind":"inline","literalEnd":134,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"82a3537ff0dbce7eec35d69edc3a189ee6f17d82f353a553f9aa96cb0be3ce89","literalSize":4,"literalStart":130,"ordinal":12,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":134,"tokenStart":130,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',13,'{"cell":"B2","cellEnd":194,"cellStart":147,"kind":"inline","literalEnd":181,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"bc7b047a694516575d0e5e3bcf9dac08b21153554d27465116f40ee55eaf0b53","literalSize":3,"literalStart":178,"ordinal":13,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":181,"tokenStart":178,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',14,'{"cell":"C2","cellEnd":242,"cellStart":194,"kind":"inline","literalEnd":229,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"385cfdbc00ec32031699460779c15099b2bba3cad0e440fffb08e10df0acb9e1","literalSize":4,"literalStart":225,"ordinal":14,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":229,"tokenStart":225,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',15,'{"cell":"D2","cellEnd":294,"cellStart":242,"kind":"inline","literalEnd":281,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"1a7b308d8df661bad4338cb6acfa57891ac9d97b434d315b993214248ca3ddb2","literalSize":8,"literalStart":273,"ordinal":15,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":281,"tokenStart":273,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',16,'{"cell":"E2","cellEnd":343,"cellStart":294,"kind":"inline","literalEnd":330,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"ab5aa97074c454a0632057e704220d9a6678fbf773a0a5806fc09b8173b07309","literalSize":5,"literalStart":325,"ordinal":16,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":330,"tokenStart":325,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',17,'{"cell":"A7","cellEnd":420,"cellStart":360,"kind":"inline","literalEnd":407,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"f1cbe34498657fada6134b45a05b104c16aba720082fbe02a6ff6a1611b1cfa2","literalSize":16,"literalStart":391,"ordinal":17,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":407,"tokenStart":391,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',18,'{"cell":"A9","cellEnd":486,"cellStart":437,"kind":"inline","literalEnd":473,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"c226b0485361a7d12f677de5fd6d094fce775723bed9f5cb44000056b45636fc","literalSize":5,"literalStart":468,"ordinal":18,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":473,"tokenStart":468,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',19,'{"cell":"B9","cellEnd":514,"cellStart":486,"kind":"shared","literalEnd":109,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"9fc68c1275e804795dda497cb56537d340d04205a4abfdb753c3db814bdef0fc","literalSize":5,"literalStart":104,"ordinal":19,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":506,"tokenStart":505,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',20,'{"cell":"C9","cellEnd":542,"cellStart":514,"kind":"shared","literalEnd":128,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":125,"ordinal":20,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":534,"tokenStart":533,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',21,'{"cell":"D9","cellEnd":567,"cellStart":542,"kind":"number","literalEnd":559,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"4cc23abdbdc20da8971c8095778646615d4de843efa5530776cd04f64e692aba","literalSize":4,"literalStart":555,"ordinal":21,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":559,"tokenStart":555,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',22,'{"cell":"E9","cellEnd":614,"cellStart":567,"kind":"inline","literalEnd":601,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"da4270e3735a3418c9d462af2e17d045132dede43df058e85b1f0399fcf96f1b","literalSize":3,"literalStart":598,"ordinal":22,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":601,"tokenStart":598,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',23,'{"cell":"A13","cellEnd":684,"cellStart":632,"kind":"inline","literalEnd":671,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"b764cdc0eab7137467211272fa539f1260d1bf2e71bcf6ff3bdc960f5c16aa14","literalSize":7,"literalStart":664,"ordinal":23,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":671,"tokenStart":664,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',24,'{"cell":"B13","cellEnd":738,"cellStart":684,"kind":"inline","literalEnd":725,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"f70dc07ce54c88725e6a3358a6340385f6886203b6e706633950c9e276b834f0","literalSize":9,"literalStart":716,"ordinal":24,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":725,"tokenStart":716,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',25,'{"cell":"C13","cellEnd":767,"cellStart":738,"kind":"shared","literalEnd":128,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":125,"ordinal":25,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":759,"tokenStart":758,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',26,'{"cell":"D13","cellEnd":790,"cellStart":767,"kind":"number","literalEnd":782,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b","literalSize":1,"literalStart":781,"ordinal":26,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":782,"tokenStart":781,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',27,'{"cell":"E13","cellEnd":847,"cellStart":790,"kind":"inline","literalEnd":834,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"3a47883dbd01b654570867fed66cd77cad7f2561f277ce1d345d176699b327f4","literalSize":12,"literalStart":822,"ordinal":27,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":834,"tokenStart":822,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',28,'{"cell":"A20","cellEnd":919,"cellStart":865,"kind":"inline","literalEnd":906,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"70a8b6912f2ef82fd38f1658b8533a40d079abde48449368ad17d26f3f3fa589","literalSize":9,"literalStart":897,"ordinal":28,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":906,"tokenStart":897,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',29,'{"cell":"B20","cellEnd":969,"cellStart":919,"kind":"inline","literalEnd":956,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"67e9cb12f7c936006314256240f14784285e8122825e36252d325973918fe348","literalSize":5,"literalStart":951,"ordinal":29,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":956,"tokenStart":951,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',30,'{"cell":"C20","cellEnd":998,"cellStart":969,"kind":"shared","literalEnd":128,"literalMemberIndex":6,"literalMemberPath":"xl/sharedStrings.xml","literalMemberSha256":"db1731d65ecc0b3cff6cb6a3a092a8779e76c7883cee10a2c03416cf53ca1294","literalSha256":"d7d4f59db48fb4b8d9fe1fe1b7ec5bff489fc305e0ce38500bbb4acc2166e4ca","literalSize":3,"literalStart":125,"ordinal":30,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":990,"tokenStart":989,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',31,'{"cell":"D20","cellEnd":1021,"cellStart":998,"kind":"number","literalEnd":1013,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b","literalSize":1,"literalStart":1012,"ordinal":31,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":1013,"tokenStart":1012,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb),
 ('av-control',32,'{"cell":"E20","cellEnd":1134,"cellStart":1021,"kind":"inline","literalEnd":1121,"literalMemberIndex":5,"literalMemberPath":"xl/worksheets/sheet2.xml","literalMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342","literalSha256":"275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f","literalSize":68,"literalStart":1053,"ordinal":32,"sheetId":2,"sheetPath":"xl/worksheets/sheet2.xml","tokenEnd":1121,"tokenStart":1053,"worksheetMemberIndex":5,"worksheetMemberSha256":"2d70c2ff12be5a0febdfa92a84ff15d234f26c30546375862dc38ed55e8b6342"}'::jsonb);

CREATE FUNCTION m46.xlsx_dry_rotate_corpus() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (to_jsonb(OLD)-'enabled') IS DISTINCT FROM (to_jsonb(NEW)-'enabled') THEN
  RAISE EXCEPTION 'M46_XLSX_DRY_CORPUS_IMMUTABLE';
 END IF;
 IF OLD.enabled IS DISTINCT FROM NEW.enabled THEN NEW.generation:=OLD.generation+1; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER xlsx_dry_corpus_rotate BEFORE UPDATE ON m46.xlsx_dry_corpus FOR EACH ROW EXECUTE FUNCTION m46.xlsx_dry_rotate_corpus();
CREATE TRIGGER xlsx_dry_corpus_delete BEFORE DELETE ON m46.xlsx_dry_corpus FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history();
CREATE TRIGGER xlsx_dry_corpus_truncate BEFORE TRUNCATE ON m46.xlsx_dry_corpus FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate();

CREATE TABLE m46.xlsx_dry_health(
 singleton boolean PRIMARY KEY CHECK(singleton), ready boolean NOT NULL DEFAULT false,
 epoch bigint NOT NULL DEFAULT 1 CHECK(epoch BETWEEN 1 AND 9007199254740991),
 observed_at timestamptz NOT NULL DEFAULT clock_timestamp(), instance text, engine text, db_version text,
 db_date timestamptz, fingerprint bytea, probe_before_ms bigint, probe_after_ms bigint,
 last_probe_after_ms bigint,
 CHECK(NOT ready OR (instance IS NOT NULL AND engine='ClamAV 1.4.7' AND db_version IS NOT NULL
       AND db_date IS NOT NULL AND octet_length(fingerprint)=32 AND probe_before_ms<probe_after_ms
       AND last_probe_after_ms=probe_after_ms))
);
INSERT INTO m46.xlsx_dry_health(singleton) VALUES(true);
CREATE TRIGGER xlsx_dry_health_delete BEFORE DELETE ON m46.xlsx_dry_health FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history();
CREATE TRIGGER xlsx_dry_health_truncate BEFORE TRUNCATE ON m46.xlsx_dry_health FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate();

CREATE TABLE m46.xlsx_dry_claim_binding(
 job_id uuid NOT NULL REFERENCES public.inquiry_source_document_scan_job(id),
 job_version integer NOT NULL CHECK(job_version=2),
 lease_hash bytea NOT NULL UNIQUE CHECK(octet_length(lease_hash)=32),
 document_id uuid NOT NULL UNIQUE REFERENCES public.inquiry_source_document(id),
 inquiry_id uuid NOT NULL REFERENCES public.inquiry(id),
 upload_intent_id uuid NOT NULL UNIQUE REFERENCES public.inquiry_upload_intent(id),
 storage_key text NOT NULL CHECK(storage_key ~ '^[0-9a-f]{64}$'),
 fixture_id text NOT NULL REFERENCES m46.xlsx_dry_corpus(fixture_id),
 sha bytea NOT NULL CHECK(octet_length(sha)=32), size_bytes bigint NOT NULL CHECK(size_bytes IN (4073,2209,2280)),
 source_mime text NOT NULL CHECK(source_mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
 negative_profile text NOT NULL DEFAULT 'NEGATIVE-SCAN-1' CHECK(negative_profile='NEGATIVE-SCAN-1'),
 negative_generation bigint NOT NULL CHECK(negative_generation BETWEEN 1 AND 9007199254740991),
 corpus_generation bigint NOT NULL CHECK(corpus_generation BETWEEN 1 AND 9007199254740991),
 health_epoch bigint NOT NULL CHECK(health_epoch BETWEEN 1 AND 9007199254740991), scanner_instance text NOT NULL,
 engine text NOT NULL CHECK(engine='ClamAV 1.4.7'), db_version text NOT NULL, db_date timestamptz NOT NULL,
 fingerprint bytea NOT NULL CHECK(octet_length(fingerprint)=32),
 claimed_at timestamptz NOT NULL, lease_expires_at timestamptz NOT NULL,
 installation_run uuid NOT NULL REFERENCES m46.xlsx_dry_installation(installation_run),
 mode text NOT NULL CHECK(mode IN ('GENUINE','CONTROLLED')),
 claim_request uuid NOT NULL UNIQUE, claim_audit_id uuid NOT NULL UNIQUE,
 producer name NOT NULL CHECK(producer='stdu_m46_xlsx_scan_test'),
 PRIMARY KEY(job_id,job_version), CHECK(lease_expires_at=claimed_at+interval '240 seconds'),
 FOREIGN KEY(sha,size_bytes,negative_profile) REFERENCES m46.fixture_corpus(sha,size_bytes,profile) ON DELETE RESTRICT
);
CREATE TABLE m46.xlsx_dry_challenge(
 job_id uuid NOT NULL, job_version integer NOT NULL, snapshot_ms bigint NOT NULL,
 snapshot_text text NOT NULL CHECK(octet_length(snapshot_text) BETWEEN 1 AND 4096),
 snapshot_sha bytea NOT NULL CHECK(octet_length(snapshot_sha)=32),
 producer name NOT NULL CHECK(producer='stdu_m46_xlsx_verifier_test'),
 PRIMARY KEY(job_id,job_version), FOREIGN KEY(job_id,job_version) REFERENCES m46.xlsx_dry_claim_binding(job_id,job_version)
);
CREATE TABLE m46.xlsx_dry_raw_evidence(
 job_id uuid NOT NULL, job_version integer NOT NULL, observation jsonb NOT NULL,
 body_sha bytea NOT NULL CHECK(octet_length(body_sha)=32), probe_after_ms bigint NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 producer name NOT NULL CHECK(producer='stdu_m46_xlsx_scan_test'),
 PRIMARY KEY(job_id,job_version), FOREIGN KEY(job_id,job_version) REFERENCES m46.xlsx_dry_claim_binding(job_id,job_version)
);
CREATE TABLE m46.xlsx_dry_verifier_evidence(
 job_id uuid NOT NULL, job_version integer NOT NULL, candidate jsonb NOT NULL,
 body_sha bytea NOT NULL CHECK(octet_length(body_sha)=32), manifest_sha bytea NOT NULL CHECK(octet_length(manifest_sha)=32),
 probe_after_ms bigint NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 producer name NOT NULL CHECK(producer='stdu_m46_xlsx_verifier_test'),
 PRIMARY KEY(job_id,job_version), FOREIGN KEY(job_id,job_version) REFERENCES m46.xlsx_dry_challenge(job_id,job_version)
);
CREATE TABLE m46.xlsx_dry_receipt(
 job_id uuid NOT NULL, job_version integer NOT NULL, receipt jsonb NOT NULL CHECK(receipt->>'authority'='NONE'),
 receipt_sha bytea NOT NULL CHECK(octet_length(receipt_sha)=32), closed_at timestamptz NOT NULL,
 PRIMARY KEY(job_id,job_version), FOREIGN KEY(job_id,job_version) REFERENCES m46.xlsx_dry_raw_evidence(job_id,job_version),
 FOREIGN KEY(job_id,job_version) REFERENCES m46.xlsx_dry_verifier_evidence(job_id,job_version)
);
DO $$
DECLARE n text;
BEGIN
 FOREACH n IN ARRAY ARRAY['xlsx_dry_installation','xlsx_dry_expected_member','xlsx_dry_expected_occurrence',
  'xlsx_dry_claim_binding','xlsx_dry_challenge','xlsx_dry_raw_evidence','xlsx_dry_verifier_evidence','xlsx_dry_receipt'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON m46.%I FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history()',n||'_immutable',n);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON m46.%I FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate()',n||'_no_truncate',n);
 END LOOP;
 FOREACH n IN ARRAY ARRAY['xlsx_dry_installation','xlsx_dry_corpus','xlsx_dry_expected_member','xlsx_dry_expected_occurrence',
  'xlsx_dry_health','xlsx_dry_claim_binding','xlsx_dry_challenge','xlsx_dry_raw_evidence','xlsx_dry_verifier_evidence','xlsx_dry_receipt'] LOOP
  EXECUTE format('ALTER TABLE m46.%I OWNER TO stdu_m46_xlsx_dry_owner',n);
  EXECUTE format('REVOKE ALL ON TABLE m46.%I FROM PUBLIC,stdu_m46_xlsx_dry_raw,stdu_m46_xlsx_dry_verifier,stdu_m46_xlsx_dry_monitor',n);
 END LOOP;
END $$;
CREATE FUNCTION m46.xlsx_dry_must(ok boolean) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'M46_XLSX_DRY_REFUSED' USING ERRCODE='42501'; END IF; END $$;
CREATE FUNCTION m46.xlsx_dry_ms(t timestamptz) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT floor(extract(epoch FROM t)*1000)::bigint
$$;
CREATE FUNCTION m46.xlsx_dry_date(t timestamptz) RETURNS text LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT to_char(t AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;
CREATE FUNCTION m46.xlsx_dry_fingerprint(en text,ver text,d timestamptz) RETURNS bytea LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT sha256(convert_to('["'||en||'","'||ver||'","'||m46.xlsx_dry_date(d)||'"]','UTF8'))
$$;
-- Bounded canonical JSON for the closed ASCII/int-only evidence shapes.
CREATE FUNCTION m46.xlsx_dry_canonical(value jsonb, depth integer DEFAULT 0) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE kind text; out_text text;
BEGIN
 PERFORM m46.xlsx_dry_must(value IS NOT NULL AND depth BETWEEN 0 AND 16);
 kind:=jsonb_typeof(value);
 IF kind='object' THEN
  PERFORM m46.xlsx_dry_must((SELECT count(*) FROM jsonb_object_keys(value))<=64);
  SELECT '{'||coalesce(string_agg(to_jsonb(k)::text||':'||m46.xlsx_dry_canonical(v,depth+1),',' ORDER BY k COLLATE "C"),'')||'}'
   INTO out_text FROM jsonb_each(value) AS e(k,v);
 ELSIF kind='array' THEN
  PERFORM m46.xlsx_dry_must(jsonb_array_length(value)<=64);
  SELECT '['||coalesce(string_agg(m46.xlsx_dry_canonical(v,depth+1),',' ORDER BY o),'')||']'
   INTO out_text FROM jsonb_array_elements(value) WITH ORDINALITY AS e(v,o);
 ELSIF kind='string' THEN
  PERFORM m46.xlsx_dry_must((value#>>'{}') COLLATE "C" ~ '^[ -~]*$');
  out_text:=value::text;
 ELSIF kind='number' THEN
  PERFORM m46.xlsx_dry_must(value::text ~ '^(0|[1-9][0-9]{0,15})$' AND (value::text)::numeric<=9007199254740991);
  out_text:=value::text;
 ELSIF kind IN ('boolean','null') THEN out_text:=value::text;
 ELSE RAISE EXCEPTION 'M46_XLSX_DRY_REFUSED' USING ERRCODE='42501'; END IF;
 RETURN out_text;
END $$;
-- Count actual structured nesting in the bounded ASCII input before jsonb
-- allocation. Strings/escaped quotes cannot hide a seventeenth container.
CREATE FUNCTION m46.xlsx_dry_parse(p_text text,p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jsonb; data bytea; pos integer; c integer; depth integer:=0; quoted boolean:=false; escaped boolean:=false;
BEGIN
 PERFORM m46.xlsx_dry_must(octet_length(p_text) BETWEEN 1 AND p_limit AND p_text COLLATE "C" ~ '^[ -~]+$');
 data:=convert_to(p_text,'UTF8');
 FOR pos IN 0..octet_length(data)-1 LOOP
  c:=get_byte(data,pos);
  IF quoted THEN
   IF escaped THEN escaped:=false;
   ELSIF c=92 THEN escaped:=true;
   ELSIF c=34 THEN quoted:=false; END IF;
  ELSIF c=34 THEN quoted:=true;
  ELSIF c IN (123,91) THEN depth:=depth+1; PERFORM m46.xlsx_dry_must(depth<=16);
  ELSIF c IN (125,93) THEN depth:=depth-1; PERFORM m46.xlsx_dry_must(depth>=0);
  END IF;
 END LOOP;
 PERFORM m46.xlsx_dry_must(depth=0 AND NOT quoted AND NOT escaped);
 j:=p_text::jsonb;
 -- Exact round trip denies duplicate keys, alternate numeric spellings,
 -- whitespace, non-ASCII and non-canonical input before trust comparisons.
 PERFORM m46.xlsx_dry_must(jsonb_typeof(j)='object' AND m46.xlsx_dry_canonical(j)=p_text);
 RETURN j;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_XLSX_DRY_REFUSED' USING ERRCODE='42501';
END $$;
CREATE FUNCTION m46.xlsx_dry_keys(j jsonb,keys text[]) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN jsonb_typeof(j)='object' THEN j ?& keys AND (SELECT count(*) FROM jsonb_object_keys(j))=cardinality(keys) ELSE false END
$$;

CREATE FUNCTION m46.xlsx_dry_marker() RETURNS m46.xlsx_dry_installation
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE marker m46.xlsx_dry_installation%ROWTYPE;
BEGIN
 SELECT * INTO STRICT marker FROM m46.xlsx_dry_installation WHERE singleton FOR SHARE;
 PERFORM m46.xlsx_dry_must(marker.profile='XLSX-TEXT-1-LITERAL-1' AND marker.schema='m46-xlsx-literal-db-dry-installation-v1'
  AND marker.mode IN ('GENUINE','CONTROLLED') AND current_database()='stdu_m46_isolated');
 RETURN marker;
END $$;
CREATE FUNCTION m46.xlsx_dry_role(action text) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE group_name text; role_count integer;
BEGIN
 group_name:=CASE action WHEN 'raw' THEN 'stdu_m46_xlsx_dry_raw'
  WHEN 'verifier' THEN 'stdu_m46_xlsx_dry_verifier' WHEN 'monitor' THEN 'stdu_m46_xlsx_dry_monitor' END;
 SELECT count(*) INTO role_count FROM pg_auth_members m JOIN pg_roles u ON u.oid=m.member WHERE u.rolname=session_user;
 PERFORM m46.xlsx_dry_must(group_name IS NOT NULL AND role_count=CASE WHEN action='raw' THEN 2 ELSE 1 END
 AND EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles u ON u.oid=m.member JOIN pg_roles g ON g.oid=m.roleid
    WHERE u.rolname=session_user AND g.rolname=group_name AND m.inherit_option AND NOT m.set_option AND NOT m.admin_option)
 AND (action<>'raw' OR EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles u ON u.oid=m.member JOIN pg_roles g ON g.oid=m.roleid
    WHERE u.rolname=session_user AND g.rolname='stdu_scan_worker' AND NOT m.inherit_option AND NOT m.set_option AND NOT m.admin_option)));
 IF action='raw' THEN
  PERFORM m46.xlsx_dry_must(session_user='stdu_m46_xlsx_scan_test'
   AND pg_has_role(session_user,'stdu_m46_xlsx_dry_raw','MEMBER')
   AND pg_has_role(session_user,'stdu_scan_worker','MEMBER')
   AND NOT pg_has_role(session_user,'stdu_scan_worker','USAGE')
   AND NOT pg_has_role(session_user,'stdu_scan_worker','SET')
   AND NOT pg_has_role(session_user,'stdu_m46_xlsx_dry_verifier','MEMBER')
   AND NOT pg_has_role(session_user,'stdu_m46_xlsx_dry_monitor','MEMBER')
   AND NOT has_function_privilege(session_user,'m46.pin_scan_profile(uuid,integer,bytea,text,bytea,bigint)','EXECUTE')
   AND NOT has_function_privilege(session_user,'m46.note_scanner_readiness(boolean,text,text,timestamptz,bytea)','EXECUTE')
   AND NOT has_function_privilege(session_user,'public.inquiry_scan_read_authorized(uuid,integer,bytea)','EXECUTE')
   AND NOT has_function_privilege(session_user,'public.inquiry_scan_claim(bytea,uuid)','EXECUTE')
   AND NOT has_function_privilege(session_user,'public.inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid)','EXECUTE'));
 ELSIF action='verifier' THEN
  PERFORM m46.xlsx_dry_must(session_user='stdu_m46_xlsx_verifier_test'
   AND pg_has_role(session_user,'stdu_m46_xlsx_dry_verifier','MEMBER')
   AND NOT pg_has_role(session_user,'stdu_scan_worker','MEMBER')
   AND NOT pg_has_role(session_user,'stdu_m46_xlsx_dry_raw','MEMBER')
   AND NOT pg_has_role(session_user,'stdu_m46_xlsx_dry_monitor','MEMBER'));
 ELSIF action='monitor' THEN
  PERFORM m46.xlsx_dry_must(session_user='stdu_m46_xlsx_monitor_test'
   AND pg_has_role(session_user,'stdu_m46_xlsx_dry_monitor','MEMBER')
   AND NOT pg_has_role(session_user,'stdu_scan_worker','MEMBER')
   AND NOT pg_has_role(session_user,'stdu_m46_xlsx_dry_raw','MEMBER')
   AND NOT pg_has_role(session_user,'stdu_m46_xlsx_dry_verifier','MEMBER'));
 ELSE PERFORM m46.xlsx_dry_must(false); END IF;
 -- None of the dedicated LOGINs may carry a legacy admission or CSV
 -- evidence identity. NOLOGIN owner is not granted to any caller.
 PERFORM m46.xlsx_dry_must(NOT pg_has_role(session_user,'stdu_runtime','MEMBER')
  AND NOT pg_has_role(session_user,'stdu_m46_processor','MEMBER')
  AND NOT pg_has_role(session_user,'stdu_m46_verifier','MEMBER')
  AND NOT pg_has_role(session_user,'stdu_scan_operator','MEMBER')
  AND NOT pg_has_role(session_user,'stdu_m46_xlsx_dry_owner','MEMBER')
  AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT
    (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)));
 -- PostgreSQL 18 settings must bound this actual session, not merely a
 -- claimed client-side configuration. The wrapper's own lock_timeout SET
 -- applies before this check. Server limits do not prove timely COMMIT.
 PERFORM m46.xlsx_dry_must((SELECT count(*)=4 AND bool_and(unit='ms' AND setting::integer BETWEEN 1 AND CASE name
   WHEN 'lock_timeout' THEN 1500 WHEN 'statement_timeout' THEN 3500 WHEN 'transaction_timeout' THEN 5000
   WHEN 'idle_in_transaction_session_timeout' THEN 1000 END)
   FROM pg_settings WHERE name IN ('lock_timeout','statement_timeout','transaction_timeout','idle_in_transaction_session_timeout')));
 PERFORM m46.xlsx_dry_marker();
END $$;

CREATE FUNCTION m46.xlsx_dry_identity()
RETURNS TABLE(installation_run uuid,mode text,profile text,schema text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE marker m46.xlsx_dry_installation%ROWTYPE;
BEGIN
 PERFORM m46.xlsx_dry_role(CASE session_user WHEN 'stdu_m46_xlsx_scan_test' THEN 'raw'
  WHEN 'stdu_m46_xlsx_verifier_test' THEN 'verifier' WHEN 'stdu_m46_xlsx_monitor_test' THEN 'monitor' ELSE 'invalid' END);
 marker:=m46.xlsx_dry_marker();
 RETURN QUERY SELECT marker.installation_run,marker.mode,marker.profile,marker.schema;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_XLSX_DRY_IDENTITY_REFUSED' USING ERRCODE='42501';
END $$;

CREATE FUNCTION m46.xlsx_dry_note_health(p_ready boolean,p_instance text,p_engine text,p_db_version text,
 p_db_date timestamptz,p_fingerprint bytea,p_probe_before_ms bigint,p_probe_after_ms bigint)
RETURNS TABLE(accepted boolean,health_epoch bigint,observed_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE h m46.xlsx_dry_health%ROWTYPE; t timestamptz; ms bigint; ok boolean; ep bigint;
BEGIN
 PERFORM m46.xlsx_dry_role('monitor');
 SELECT * INTO STRICT h FROM m46.xlsx_dry_health WHERE singleton FOR UPDATE;
 t:=clock_timestamp(); ms:=m46.xlsx_dry_ms(t);
 ok:=coalesce(p_ready AND p_instance COLLATE "C" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9]{1,10}:[0-9]{1,20}$'
  AND p_engine='ClamAV 1.4.7' AND p_db_version COLLATE "C" ~ '^[1-9][0-9]{0,9}$'
  AND p_db_date BETWEEN t-interval '24 hours' AND t AND p_db_date=date_trunc('second',p_db_date)
  AND octet_length(p_fingerprint)=32 AND p_fingerprint=m46.xlsx_dry_fingerprint(p_engine,p_db_version,p_db_date)
  AND p_probe_before_ms>=ms-5000 AND p_probe_before_ms<p_probe_after_ms AND p_probe_after_ms<=ms
  AND (h.last_probe_after_ms IS NULL OR p_probe_after_ms>h.last_probe_after_ms),false);
 ep:=h.epoch+CASE WHEN NOT ok OR (h.ready,h.instance,h.fingerprint) IS DISTINCT FROM
  (ok,CASE WHEN ok THEN p_instance END,CASE WHEN ok THEN p_fingerprint END)
  OR h.observed_at+interval '10 seconds'<=t
  OR (h.ready AND (h.probe_after_ms<ms-5000 OR h.db_date<t-interval '24 hours')) THEN 1 ELSE 0 END;
 UPDATE m46.xlsx_dry_health SET ready=ok,epoch=ep,observed_at=t,
  instance=CASE WHEN ok THEN p_instance END,engine=CASE WHEN ok THEN p_engine END,
  db_version=CASE WHEN ok THEN p_db_version END,db_date=CASE WHEN ok THEN p_db_date END,
  fingerprint=CASE WHEN ok THEN p_fingerprint END,probe_before_ms=CASE WHEN ok THEN p_probe_before_ms END,
  probe_after_ms=CASE WHEN ok THEN p_probe_after_ms END,
  last_probe_after_ms=CASE WHEN ok THEN p_probe_after_ms ELSE h.last_probe_after_ms END WHERE singleton;
 IF ok AND (clock_timestamp()>=t+interval '5 seconds'
            OR m46.xlsx_dry_ms(clock_timestamp())-p_probe_after_ms>5000)
 THEN
  UPDATE m46.xlsx_dry_health SET ready=false,epoch=epoch+1,observed_at=clock_timestamp(),
   instance=NULL,engine=NULL,db_version=NULL,db_date=NULL,fingerprint=NULL,probe_before_ms=NULL,probe_after_ms=NULL WHERE singleton;
  RETURN QUERY SELECT false,x.epoch,x.observed_at FROM m46.xlsx_dry_health x WHERE singleton; RETURN;
 END IF;
 RETURN QUERY SELECT ok,ep,t;
END $$;
CREATE FUNCTION m46.xlsx_dry_health_ok(h m46.xlsx_dry_health,t timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(h.ready AND h.observed_at<=t AND t<h.observed_at+interval '10 seconds'
  AND h.engine='ClamAV 1.4.7' AND h.db_date BETWEEN t-interval '24 hours' AND t
  AND h.fingerprint=m46.xlsx_dry_fingerprint(h.engine,h.db_version,h.db_date)
  AND h.probe_after_ms BETWEEN m46.xlsx_dry_ms(t)-5000 AND m46.xlsx_dry_ms(t)
  AND h.probe_before_ms<h.probe_after_ms,false)
$$;
CREATE FUNCTION m46.xlsx_dry_source_ok(j public.inquiry_source_document_scan_job,
 s public.inquiry_source_document,i public.inquiry_upload_intent) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(j.source_document_id=s.id AND j.source_storage_key=s.storage_key
  AND j.source_sha256=s.sha256 AND j.source_size_bytes=s.size_bytes
  AND s.safety_state IN ('QUARANTINED','SCAN_ERROR') AND s.size_bytes BETWEEN 1 AND 1048576
  AND s.detected_mime_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' AND right(s.original_filename,5)='.xlsx' AND i.safe_filename=s.original_filename AND right(i.safe_filename,5)='.xlsx'
  AND i.id=s.upload_intent_id AND i.inquiry_id=s.inquiry_id AND i.state='CONSUMED'
  AND i.declared_mime_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' AND i.declared_size_bytes=s.size_bytes
  AND i.expected_sha256=s.sha256,false)
$$;


CREATE UNIQUE INDEX xlsx_dry_genuine_fixture_once ON m46.xlsx_dry_claim_binding(fixture_id) WHERE mode='GENUINE';
CREATE FUNCTION m46.xlsx_dry_no_authority(p_job uuid,p_document uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT 1 FROM m46.profile_proof x WHERE x.job_id=p_job OR x.document_id=p_document)
    AND NOT EXISTS(SELECT 1 FROM m46.processing_grant x WHERE x.job_id=p_job OR x.document_id=p_document)
    AND NOT EXISTS(SELECT 1 FROM m46.extraction_run x WHERE x.document_id=p_document)
$$;
CREATE FUNCTION m46.xlsx_dry_claim_audit(p_job uuid,p_version integer,p_request uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a record;
BEGIN
 SELECT id,actor_kind,operator_label,entity_type,outcome,reason_code,request_id,changes INTO STRICT a
 FROM public.audit_event WHERE action='inquiry.document.scan_job_control_changed' AND entity_id=p_job;
 PERFORM m46.xlsx_dry_must(a.actor_kind='OPERATOR' AND a.operator_label='inquiry-scanner-worker'
  AND a.entity_type='InquirySourceDocumentScanJob' AND a.outcome='SUCCESS' AND a.reason_code='SCAN_ATTEMPT_CLAIMED'
  AND a.request_id=p_request AND a.changes=jsonb_build_object('version',p_version));
 RETURN a.id;
END $$;
CREATE FUNCTION m46.xlsx_dry_close_audit(p_document uuid,p_version integer,p_request uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a record;
BEGIN
 SELECT id,actor_kind,operator_label,entity_type,outcome,reason_code,request_id,changes INTO STRICT a
 FROM public.audit_event WHERE action='inquiry.document.scan_state_changed' AND entity_id=p_document;
 PERFORM m46.xlsx_dry_must(a.actor_kind='OPERATOR' AND a.operator_label='inquiry-scanner-worker'
  AND a.entity_type='InquirySourceDocument' AND a.outcome='FAILURE' AND a.reason_code='INTERNAL_ERROR'
  AND a.request_id=p_request AND a.changes=jsonb_build_object('previousState','QUARANTINED','state','SCAN_ERROR','version',p_version));
 RETURN a.id;
END $$;
CREATE FUNCTION m46.xlsx_dry_deadline(b m46.xlsx_dry_claim_binding) RETURNS timestamptz
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT least(b.claimed_at+interval '180 seconds',b.lease_expires_at-interval '60 seconds')
$$;

-- Claim wrapper: a zero-row or mismatching legacy claim raises in the same
-- SQL transaction, rolling back EVERY legacy side effect.
CREATE FUNCTION m46.xlsx_dry_claim(p_document uuid,p_lease_hash bytea,p_request uuid)
RETURNS TABLE(job_id uuid,source_document_id uuid,expected_sha256 bytea,expected_size_bytes bigint,
 profile_limit_bytes bigint,job_version integer,lease_expires_at timestamptz,source_mime text,
 inquiry_id uuid,fixture_id text,negative_generation bigint,corpus_generation bigint,
 health_epoch bigint,scanner_instance text,scanner_fingerprint bytea,claimed_ms bigint,
 installation_run uuid,mode text,claim_request uuid,upload_intent_id uuid,deadline_ms bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE r record; j public.inquiry_source_document_scan_job%ROWTYPE; s public.inquiry_source_document%ROWTYPE;
 i public.inquiry_upload_intent%ROWTYPE; n m46.fixture_corpus%ROWTYPE; c m46.xlsx_dry_corpus%ROWTYPE;
 h m46.xlsx_dry_health%ROWTYPE; b m46.xlsx_dry_claim_binding%ROWTYPE; t timestamptz;
 marker m46.xlsx_dry_installation%ROWTYPE; wanted_job uuid; audit_id uuid;
BEGIN
 PERFORM m46.xlsx_dry_role('raw');
 marker:=m46.xlsx_dry_marker();
 PERFORM m46.xlsx_dry_must(p_document IS NOT NULL AND p_request IS NOT NULL AND octet_length(p_lease_hash)=32
  AND pg_try_advisory_xact_lock(1398031445,46));
 SELECT x.id INTO STRICT wanted_job FROM public.inquiry_source_document_scan_job x
   JOIN public.inquiry_source_document d ON d.id=x.source_document_id
   JOIN m46.xlsx_dry_corpus q ON (q.sha,q.size_bytes)=(d.sha256,d.size_bytes) AND q.enabled
 WHERE d.id=p_document AND d.safety_state='QUARANTINED'
   AND x.status='PENDING' AND x.version=1 AND x.attempt_count=0
   AND m46.xlsx_dry_no_authority(x.id,d.id)
   AND NOT EXISTS(SELECT 1 FROM public.audit_event a WHERE
      (a.action='inquiry.document.scan_job_control_changed' AND a.entity_id=x.id)
       OR (a.action='inquiry.document.scan_state_changed' AND a.entity_id=d.id));
 -- No source/state transition on already SCAN_ERROR. No second active binding.
 SELECT * INTO STRICT r FROM public.inquiry_scan_claim(p_lease_hash,p_request);
 PERFORM m46.xlsx_dry_must(FOUND AND r.job_id=wanted_job AND r.source_document_id=p_document
   AND r.source_mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
   AND r.expected_size_bytes IN (4073,2209,2280));
 SELECT x.* INTO STRICT j FROM public.inquiry_source_document_scan_job x WHERE x.id=r.job_id FOR UPDATE;
 SELECT x.* INTO STRICT s FROM public.inquiry_source_document x WHERE x.id=j.source_document_id FOR SHARE;
 SELECT x.* INTO STRICT i FROM public.inquiry_upload_intent x WHERE x.id=s.upload_intent_id FOR SHARE;
 SELECT x.* INTO STRICT n FROM m46.fixture_corpus x WHERE x.sha=s.sha256 AND x.size_bytes=s.size_bytes
   AND x.profile='NEGATIVE-SCAN-1' FOR SHARE;
 SELECT x.* INTO STRICT c FROM m46.xlsx_dry_corpus x WHERE x.sha=s.sha256 AND x.size_bytes=s.size_bytes FOR SHARE;
 SELECT * INTO STRICT h FROM m46.xlsx_dry_health WHERE singleton FOR SHARE;
 t:=clock_timestamp();
 PERFORM m46.xlsx_dry_must(m46.xlsx_dry_source_ok(j,s,i) AND s.id=p_document AND s.safety_state='QUARANTINED'
   AND j.status='LEASED' AND j.attempt_count=1 AND j.version=2
   AND j.version=r.job_version AND j.lease_token_hash=p_lease_hash AND j.lease_expires_at=r.lease_expires_at
   AND j.lease_expires_at=j.last_attempt_at+interval '240 seconds' AND t>=j.last_attempt_at AND t<j.last_attempt_at+interval '180 seconds'
   AND r.expected_sha256=s.sha256 AND r.expected_size_bytes=s.size_bytes AND n.enabled AND c.enabled
   AND n.generation BETWEEN 1 AND 9007199254740991 AND m46.xlsx_dry_health_ok(h,t)
   AND m46.xlsx_dry_no_authority(j.id,s.id)
   AND NOT EXISTS(SELECT 1 FROM m46.xlsx_dry_claim_binding x WHERE marker.mode='GENUINE' AND x.installation_run=marker.installation_run
    AND (x.health_epoch,x.scanner_instance,x.engine,x.db_version,x.db_date,x.fingerprint)
     IS DISTINCT FROM (h.epoch,h.instance,h.engine,h.db_version,h.db_date,h.fingerprint))
   AND NOT EXISTS(SELECT 1 FROM m46.xlsx_dry_claim_binding x JOIN public.inquiry_source_document_scan_job other ON other.id=x.job_id
     WHERE other.status='LEASED' AND other.id<>j.id));
 audit_id:=m46.xlsx_dry_claim_audit(j.id,j.version,p_request);
 INSERT INTO m46.xlsx_dry_claim_binding(job_id,job_version,lease_hash,document_id,inquiry_id,upload_intent_id,storage_key,
  fixture_id,sha,size_bytes,source_mime,negative_generation,corpus_generation,health_epoch,scanner_instance,
  engine,db_version,db_date,fingerprint,claimed_at,lease_expires_at,installation_run,mode,claim_request,claim_audit_id,producer)
 VALUES(j.id,j.version,p_lease_hash,s.id,s.inquiry_id,s.upload_intent_id,s.storage_key,c.fixture_id,s.sha256,s.size_bytes,
  s.detected_mime_type,n.generation,c.generation,h.epoch,h.instance,h.engine,h.db_version,h.db_date,h.fingerprint,
  j.last_attempt_at,j.lease_expires_at,marker.installation_run,marker.mode,p_request,audit_id,session_user) RETURNING * INTO b;
 b:=m46.xlsx_dry_current(b.job_id,b.job_version,b.lease_hash);
 t:=clock_timestamp();
 PERFORM m46.xlsx_dry_must(t>=b.claimed_at AND t<m46.xlsx_dry_deadline(b) AND m46.xlsx_dry_health_ok(h,t)
   AND m46.xlsx_dry_no_authority(b.job_id,b.document_id)
   AND m46.xlsx_dry_claim_audit(b.job_id,b.job_version,b.claim_request)=b.claim_audit_id);
 RETURN QUERY SELECT b.job_id,b.document_id,b.sha,b.size_bytes,least(r.profile_limit_bytes,1048576::bigint),
  b.job_version,b.lease_expires_at,b.source_mime,b.inquiry_id,b.fixture_id,b.negative_generation,b.corpus_generation,
  b.health_epoch,b.scanner_instance,b.fingerprint,m46.xlsx_dry_ms(b.claimed_at),b.installation_run,b.mode,b.claim_request,
  b.upload_intent_id,m46.xlsx_dry_ms(m46.xlsx_dry_deadline(b));
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_XLSX_DRY_CLAIM_REFUSED' USING ERRCODE='42501';
END $$;

-- Existing claim identity is read without a lock only to determine fixed lock
-- order; every authoritative field is checked under locks after waits.
CREATE FUNCTION m46.xlsx_dry_current(p_job uuid,p_version integer,p_lease_hash bytea)
RETURNS m46.xlsx_dry_claim_binding LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b m46.xlsx_dry_claim_binding%ROWTYPE; j public.inquiry_source_document_scan_job%ROWTYPE;
 s public.inquiry_source_document%ROWTYPE; i public.inquiry_upload_intent%ROWTYPE;
 n m46.fixture_corpus%ROWTYPE; c m46.xlsx_dry_corpus%ROWTYPE; h m46.xlsx_dry_health%ROWTYPE; t timestamptz;
 marker m46.xlsx_dry_installation%ROWTYPE;
BEGIN
 marker:=m46.xlsx_dry_marker();
 SELECT x.* INTO STRICT b FROM m46.xlsx_dry_claim_binding x WHERE x.job_id=p_job AND x.job_version=p_version AND x.lease_hash=p_lease_hash;
 SELECT x.* INTO STRICT j FROM public.inquiry_source_document_scan_job x WHERE x.id=p_job FOR UPDATE;
 SELECT x.* INTO STRICT s FROM public.inquiry_source_document x WHERE x.id=b.document_id FOR SHARE;
 SELECT x.* INTO STRICT i FROM public.inquiry_upload_intent x WHERE x.id=s.upload_intent_id FOR SHARE;
 SELECT x.* INTO STRICT n FROM m46.fixture_corpus x WHERE x.sha=b.sha AND x.size_bytes=b.size_bytes AND x.profile='NEGATIVE-SCAN-1' FOR SHARE;
 SELECT x.* INTO STRICT c FROM m46.xlsx_dry_corpus x WHERE x.fixture_id=b.fixture_id FOR SHARE;
 SELECT * INTO STRICT h FROM m46.xlsx_dry_health WHERE singleton FOR SHARE;
 SELECT x.* INTO STRICT b FROM m46.xlsx_dry_claim_binding x WHERE x.job_id=p_job AND x.job_version=p_version AND x.lease_hash=p_lease_hash FOR SHARE;
 t:=clock_timestamp();
 PERFORM m46.xlsx_dry_must(m46.xlsx_dry_source_ok(j,s,i) AND s.safety_state='QUARANTINED'
  AND j.status='LEASED' AND j.version=b.job_version AND j.attempt_count=1
  AND j.lease_token_hash=b.lease_hash AND j.lease_expires_at=b.lease_expires_at AND j.last_attempt_at=b.claimed_at
  AND s.id=b.document_id AND s.inquiry_id=b.inquiry_id AND s.upload_intent_id=b.upload_intent_id
  AND s.storage_key=b.storage_key AND s.sha256=b.sha AND s.size_bytes=b.size_bytes AND s.detected_mime_type=b.source_mime
  AND t>=b.claimed_at AND t<m46.xlsx_dry_deadline(b)
  AND marker.installation_run=b.installation_run AND marker.mode=b.mode
  AND n.enabled AND n.generation=b.negative_generation AND c.enabled AND c.generation=b.corpus_generation
  AND c.sha=b.sha AND c.size_bytes=b.size_bytes AND m46.xlsx_dry_health_ok(h,t)
  AND h.epoch=b.health_epoch AND h.instance=b.scanner_instance AND h.engine=b.engine
  AND h.db_version=b.db_version AND h.db_date=b.db_date AND h.fingerprint=b.fingerprint
  AND m46.xlsx_dry_no_authority(b.job_id,b.document_id)
  AND m46.xlsx_dry_claim_audit(b.job_id,b.job_version,b.claim_request)=b.claim_audit_id
  AND NOT EXISTS(SELECT 1 FROM public.audit_event a WHERE a.action='inquiry.document.scan_state_changed' AND a.entity_id=b.document_id));
 RETURN b;
END $$;
CREATE FUNCTION m46.xlsx_dry_snapshot(p_document uuid)
RETURNS TABLE(snapshot_text text,negative_generation bigint,snapshot_sha256 bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE b m46.xlsx_dry_claim_binding%ROWTYPE; h m46.xlsx_dry_health%ROWTYPE;
 c m46.xlsx_dry_corpus%ROWTYPE; t timestamptz; ms bigint; canon text; hash bytea;
BEGIN
 PERFORM m46.xlsx_dry_role('verifier');
 SELECT x.* INTO STRICT b FROM m46.xlsx_dry_claim_binding x JOIN public.inquiry_source_document_scan_job j ON j.id=x.job_id
  AND j.version=x.job_version AND j.lease_token_hash=x.lease_hash AND j.status='LEASED' WHERE x.document_id=p_document;
 b:=m46.xlsx_dry_current(b.job_id,b.job_version,b.lease_hash);
 SELECT * INTO STRICT h FROM m46.xlsx_dry_health WHERE singleton;
 SELECT x.* INTO STRICT c FROM m46.xlsx_dry_corpus x WHERE x.fixture_id=b.fixture_id;
 t:=clock_timestamp(); ms:=m46.xlsx_dry_ms(t);
 canon:=m46.xlsx_dry_canonical(jsonb_build_object('schema','m46-xlsx-literal-verifier-lease-input-v1','status','LEASED',
  'fixture_id',b.fixture_id,'profile','XLSX-TEXT-1-LITERAL-1','policy','spec-processing-v1',
  'job_id',b.job_id::text,'job_version',b.job_version,'inquiry_id',b.inquiry_id::text,'document_id',b.document_id::text,
  'lease_hash',encode(b.lease_hash,'hex'),'lease_expires_ms',m46.xlsx_dry_ms(b.lease_expires_at),'snapshot_ms',ms,
  'source_sha256',encode(b.sha,'hex'),'source_size',b.size_bytes,'declared_mime',b.source_mime,'detected_mime',b.source_mime,'extension','.xlsx',
  'corpus_generation',b.corpus_generation,'health_epoch',b.health_epoch,'health_observed_ms',m46.xlsx_dry_ms(h.observed_at),
  'scanner_instance',b.scanner_instance,'scanner_engine',b.engine,'scanner_db_version',b.db_version,
  'scanner_db_date',m46.xlsx_dry_date(b.db_date),'scanner_fingerprint',encode(b.fingerprint,'hex'),
  'installation_run',b.installation_run::text,'mode',b.mode,'claim_request',b.claim_request::text,'upload_intent_id',b.upload_intent_id::text,
  'claimed_ms',m46.xlsx_dry_ms(b.claimed_at),'deadline_ms',m46.xlsx_dry_ms(m46.xlsx_dry_deadline(b)),
  'negative_generation',b.negative_generation,'manifest_sha256',encode(c.manifest_sha,'hex'),
  'projection_sha256',encode(c.projection_sha,'hex'),'occurrence_inventory_sha256',encode(c.occurrence_inventory_sha,'hex')));
 hash:=sha256(convert_to(canon,'UTF8'));
 INSERT INTO m46.xlsx_dry_challenge(job_id,job_version,snapshot_ms,snapshot_text,snapshot_sha,producer)
 VALUES(b.job_id,b.job_version,ms,canon,hash,session_user);
 b:=m46.xlsx_dry_current(b.job_id,b.job_version,b.lease_hash);
 PERFORM m46.xlsx_dry_must(m46.xlsx_dry_ms(clock_timestamp())-ms<=5000);
 RETURN QUERY SELECT canon,b.negative_generation,hash;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_XLSX_DRY_SNAPSHOT_REFUSED' USING ERRCODE='42501';
END $$;
CREATE FUNCTION m46.xlsx_dry_times(b m46.xlsx_dry_claim_binding,start_ms bigint,finish_ms bigint,
 before_ms bigint,after_ms bigint,t timestamptz) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(start_ms>=m46.xlsx_dry_ms(b.claimed_at)
  AND finish_ms>=start_ms AND finish_ms-start_ms<180000 AND before_ms>=start_ms
  AND before_ms<after_ms AND after_ms<=finish_ms AND finish_ms<=m46.xlsx_dry_ms(t)
  AND m46.xlsx_dry_ms(t)-after_ms<=5000 AND finish_ms<m46.xlsx_dry_ms(m46.xlsx_dry_deadline(b)),false)
$$;
CREATE FUNCTION m46.xlsx_dry_attestation(a jsonb,b m46.xlsx_dry_claim_binding,start_ms bigint,finish_ms bigint) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF m46.xlsx_dry_keys(a,ARRAY['engine','db_version','db_date','fingerprint','age_seconds','ready']) IS DISTINCT FROM true THEN RETURN false; END IF;
 RETURN coalesce((a-'age_seconds')=jsonb_build_object('engine',b.engine,'db_version',b.db_version,
  'db_date',m46.xlsx_dry_date(b.db_date),'fingerprint',encode(b.fingerprint,'hex'),'ready',true)
  AND jsonb_typeof(a->'age_seconds')='number' AND (a->>'age_seconds')::bigint BETWEEN 0 AND 86400
  AND (a->>'age_seconds')::bigint BETWEEN floor((start_ms-m46.xlsx_dry_ms(b.db_date))/1000.0)
       AND floor((finish_ms-m46.xlsx_dry_ms(b.db_date))/1000.0),false);
END $$;


-- Only the reviewed harmless control can have either of these fixed signature
-- names. Unexpected detection is a qualification refusal, never suppressed.
CREATE FUNCTION m46.xlsx_dry_reply(reply jsonb,signature jsonb,allow_control boolean,required_signature jsonb DEFAULT NULL)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((reply='"NO_DETECTION"'::jsonb AND signature='null'::jsonb)
   OR (allow_control AND reply='"DETECTION"'::jsonb
    AND signature IN ('"Eicar-Test-Signature"'::jsonb,'"Win.Test.EICAR_HDB-1"'::jsonb)
    AND (required_signature IS NULL OR signature=required_signature)),false)
$$;

CREATE FUNCTION m46.xlsx_dry_record_raw(p_observation text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE v jsonb; b m46.xlsx_dry_claim_binding%ROWTYPE; t timestamptz;
 start_ms bigint; finish_ms bigint; before_ms bigint; after_ms bigint; duration_ms bigint; hash bytea;
BEGIN
 PERFORM m46.xlsx_dry_role('raw');
 v:=m46.xlsx_dry_parse(p_observation,8192);
 PERFORM m46.xlsx_dry_must(m46.xlsx_dry_keys(v,ARRAY['schema','authority','profile','policy','fixture_id','job_id','job_version',
  'inquiry_id','document_id','lease_hash','lease_expires_ms','source_sha256','source_size','negative_generation','corpus_generation',
  'health_epoch','complete_trailer','raw_reply','started_ms','finished_ms','duration_ms','scanner_instance','probe_before_ms',
  'probe_after_ms','start','end','body_sha256','installation_run','mode','claim_request','upload_intent_id','producer','raw_signature','raw_stream_id']));
 b:=m46.xlsx_dry_current((v->>'job_id')::uuid,(v->>'job_version')::integer,decode(v->>'lease_hash','hex'));
 PERFORM m46.xlsx_dry_must((v-ARRAY['started_ms','finished_ms','duration_ms','probe_before_ms','probe_after_ms','start','end','body_sha256','raw_reply','raw_signature'])=
  jsonb_build_object('schema','m46-xlsx-literal-raw-observation-v1','authority','NONE','profile','XLSX-TEXT-1-LITERAL-1','policy','spec-processing-v1',
   'fixture_id',b.fixture_id,'job_id',b.job_id::text,'job_version',b.job_version,'inquiry_id',b.inquiry_id::text,'document_id',b.document_id::text,
   'lease_hash',encode(b.lease_hash,'hex'),'lease_expires_ms',m46.xlsx_dry_ms(b.lease_expires_at),
   'source_sha256',encode(b.sha,'hex'),'source_size',b.size_bytes,'negative_generation',b.negative_generation,
   'corpus_generation',b.corpus_generation,'health_epoch',b.health_epoch,'complete_trailer',true,'scanner_instance',b.scanner_instance,
   'installation_run',b.installation_run::text,'mode',b.mode,'claim_request',b.claim_request::text,'upload_intent_id',b.upload_intent_id::text,
   'producer',session_user::text,'raw_stream_id',3)
  AND (SELECT bool_and(jsonb_typeof(v->k)='number') FROM unnest(ARRAY['started_ms','finished_ms','duration_ms','probe_before_ms','probe_after_ms']) AS x(k))
  AND m46.xlsx_dry_reply(v->'raw_reply',v->'raw_signature',b.fixture_id='av-control'));
 start_ms:=(v->>'started_ms')::bigint; finish_ms:=(v->>'finished_ms')::bigint;
 before_ms:=(v->>'probe_before_ms')::bigint; after_ms:=(v->>'probe_after_ms')::bigint; duration_ms:=(v->>'duration_ms')::bigint;
 t:=clock_timestamp();
 hash:=sha256(convert_to(m46.xlsx_dry_canonical(v-'body_sha256'),'UTF8'));
 PERFORM m46.xlsx_dry_must(v->'body_sha256'=to_jsonb(encode(hash,'hex')) AND m46.xlsx_dry_times(b,start_ms,finish_ms,before_ms,after_ms,t)
  AND duration_ms BETWEEN 0 AND 179999 AND abs(finish_ms-start_ms-duration_ms)<=1000
  AND m46.xlsx_dry_attestation(v->'start',b,start_ms,finish_ms) AND m46.xlsx_dry_attestation(v->'end',b,start_ms,finish_ms)
  AND (v->'start'->>'age_seconds')::bigint<=(v->'end'->>'age_seconds')::bigint);
 INSERT INTO m46.xlsx_dry_raw_evidence(job_id,job_version,observation,body_sha,probe_after_ms,producer)
 VALUES(b.job_id,b.job_version,v,hash,after_ms,session_user);
 b:=m46.xlsx_dry_current(b.job_id,b.job_version,b.lease_hash);
 PERFORM m46.xlsx_dry_must(m46.xlsx_dry_times(b,start_ms,finish_ms,before_ms,after_ms,clock_timestamp()));
 RETURN true;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_XLSX_DRY_RAW_REFUSED' USING ERRCODE='42501';
END $$;

-- Every ordered metadata object must exactly match the seeded source oracle.
-- No raw lexical values enter SQL; manifest/projection hashes are pinned.
CREATE FUNCTION m46.xlsx_dry_document_ok(doc jsonb,cal jsonb,b m46.xlsx_dry_claim_binding,c m46.xlsx_dry_corpus)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE m record; o record; seen jsonb; inventory jsonb; sig jsonb; control boolean;
BEGIN
 control:=b.fixture_id='av-control';
 PERFORM m46.xlsx_dry_must(m46.xlsx_dry_keys(doc,ARRAY['recipe','originalSize','originalSha256','originalReply','originalSignature',
  'originalStreamId','manifestSha256','projectionSha256','occurrenceInventorySha256','members','occurrences','literalBytes',
  'endVersionId','epoch','instance','probeBeforeMs','probeAfterMs','outcome','elapsedMs','pingId','startVersionId','terminalEof']));
 PERFORM m46.xlsx_dry_must((doc-ARRAY['members','occurrences','originalReply','originalSignature','probeBeforeMs','probeAfterMs','elapsedMs'])=
  jsonb_build_object('recipe',b.fixture_id,'originalSize',b.size_bytes,'originalSha256',encode(b.sha,'hex'),'originalStreamId',3,
   'manifestSha256',encode(c.manifest_sha,'hex'),'projectionSha256',encode(c.projection_sha,'hex'),
   'occurrenceInventorySha256',encode(c.occurrence_inventory_sha,'hex'),'literalBytes',c.literal_bytes,
   'endVersionId',4+c.members+c.occurrences+CASE WHEN control THEN 1 ELSE 0 END,
   'epoch',jsonb_build_object('engine',b.engine,'dbVersion',b.db_version,'dbDate',m46.xlsx_dry_date(b.db_date),'fingerprint',encode(b.fingerprint,'hex')),
   'instance',b.scanner_instance,'outcome',CASE WHEN control THEN 'REFUSED_LITERAL_DETECTION' ELSE 'OBSERVED_NO_DETECTION' END,
   'pingId',1,'startVersionId',2,'terminalEof',true)
  AND jsonb_typeof(doc->'members')='array' AND jsonb_array_length(doc->'members')=c.members
  AND jsonb_typeof(doc->'occurrences')='array' AND jsonb_array_length(doc->'occurrences')=c.occurrences
  AND (SELECT bool_and(jsonb_typeof(doc->k)='number') FROM unnest(ARRAY['probeBeforeMs','probeAfterMs','elapsedMs']) AS x(k)));
 IF control THEN
  sig:=cal->'signature';
  PERFORM m46.xlsx_dry_must(m46.xlsx_dry_keys(cal,ARRAY['size','sha256','streamId','reply','signature','sessionRecipe'])
   AND (cal-'signature')=jsonb_build_object('size',68,'sha256','275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f',
      'streamId',43,'reply','DETECTION','sessionRecipe','av-control')
   AND m46.xlsx_dry_reply(cal->'reply',sig,true));
 ELSE
  PERFORM m46.xlsx_dry_must(cal='null'::jsonb);
 END IF;
 PERFORM m46.xlsx_dry_must(m46.xlsx_dry_reply(doc->'originalReply',doc->'originalSignature',control,sig));
 PERFORM m46.xlsx_dry_must((SELECT count(*) FROM m46.xlsx_dry_expected_member x WHERE x.fixture_id=b.fixture_id)=c.members
  AND (SELECT count(*) FROM m46.xlsx_dry_expected_occurrence x WHERE x.fixture_id=b.fixture_id)=c.occurrences);
 FOR m IN SELECT index,metadata FROM m46.xlsx_dry_expected_member x WHERE x.fixture_id=b.fixture_id ORDER BY index LOOP
  seen:=doc->'members'->m.index;
  PERFORM m46.xlsx_dry_must((seen-ARRAY['streamId','scannerReply','signature'])=m.metadata
   AND seen->'streamId'=to_jsonb(4+m.index)
   AND m46.xlsx_dry_reply(seen->'scannerReply',seen->'signature',control AND m.metadata->>'path'='xl/worksheets/sheet2.xml',sig));
 END LOOP;
 FOR o IN SELECT ordinal,metadata FROM m46.xlsx_dry_expected_occurrence x WHERE x.fixture_id=b.fixture_id ORDER BY ordinal LOOP
  seen:=doc->'occurrences'->(o.ordinal-1);
  PERFORM m46.xlsx_dry_must((seen-ARRAY['streamId','scannerReply','signature'])=o.metadata
   AND seen->'streamId'=to_jsonb(3+c.members+o.ordinal)
   AND m46.xlsx_dry_reply(seen->'scannerReply',seen->'signature',control AND o.ordinal=32,sig));
  IF control AND o.ordinal=32 THEN
   PERFORM m46.xlsx_dry_must(o.metadata->>'sheetPath'='xl/worksheets/sheet2.xml' AND o.metadata->>'sheetId'='2'
    AND o.metadata->>'cell'='E20' AND o.metadata->>'kind'='inline' AND o.metadata->>'literalSize'='68'
    AND o.metadata->>'literalSha256'='275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f'
    AND seen->'streamId'='42'::jsonb AND seen->'scannerReply'='"DETECTION"'::jsonb AND seen->'signature'=sig);
  END IF;
 END LOOP;
 SELECT jsonb_agg(x.val-ARRAY['streamId','scannerReply','signature'] ORDER BY x.ord)
  INTO inventory FROM jsonb_array_elements(doc->'occurrences') WITH ORDINALITY AS x(val,ord);
 PERFORM m46.xlsx_dry_must(sha256(convert_to(m46.xlsx_dry_canonical(inventory),'UTF8'))=c.occurrence_inventory_sha
   AND (SELECT sum((x->>'literalSize')::integer) FROM jsonb_array_elements(inventory) AS e(x))=c.literal_bytes);
END $$;

CREATE FUNCTION m46.xlsx_dry_record_verifier(p_candidate_text text,p_negative_generation bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE v jsonb; snap jsonb; doc jsonb; b m46.xlsx_dry_claim_binding%ROWTYPE;
 ch m46.xlsx_dry_challenge%ROWTYPE; c m46.xlsx_dry_corpus%ROWTYPE; t timestamptz;
 start_ms bigint; finish_ms bigint; before_ms bigint; after_ms bigint; hash bytea;
BEGIN
 PERFORM m46.xlsx_dry_role('verifier');
 v:=m46.xlsx_dry_parse(p_candidate_text,98304);
 PERFORM m46.xlsx_dry_must(m46.xlsx_dry_keys(v,ARRAY['schema','authority','producer','snapshot','snapshotSha256','document',
  'calibration','startedAtMs','endedAtMs','bodySha256'])
  AND v->'schema'='"m46-xlsx-literal-db-dry-verifier-v1"'::jsonb AND v->'authority'='"NONE"'::jsonb
  AND v->'producer'=to_jsonb(session_user::text) AND jsonb_typeof(v->'startedAtMs')='number' AND jsonb_typeof(v->'endedAtMs')='number');
 snap:=v->'snapshot'; doc:=v->'document';
 b:=m46.xlsx_dry_current((snap->>'job_id')::uuid,(snap->>'job_version')::integer,decode(snap->>'lease_hash','hex'));
 SELECT x.* INTO STRICT ch FROM m46.xlsx_dry_challenge x WHERE x.job_id=b.job_id AND x.job_version=b.job_version FOR SHARE;
 SELECT x.* INTO STRICT c FROM m46.xlsx_dry_corpus x WHERE x.fixture_id=b.fixture_id;
 PERFORM m46.xlsx_dry_must(p_negative_generation=b.negative_generation AND ch.producer=session_user
  AND ch.snapshot_text=m46.xlsx_dry_canonical(snap) AND ch.snapshot_sha=sha256(convert_to(ch.snapshot_text,'UTF8'))
  AND v->'snapshotSha256'=to_jsonb(encode(ch.snapshot_sha,'hex')));
 PERFORM m46.xlsx_dry_document_ok(doc,v->'calibration',b,c);
 hash:=sha256(convert_to(m46.xlsx_dry_canonical(v-'bodySha256'),'UTF8'));
 start_ms:=(v->>'startedAtMs')::bigint; finish_ms:=(v->>'endedAtMs')::bigint;
 before_ms:=(doc->>'probeBeforeMs')::bigint; after_ms:=(doc->>'probeAfterMs')::bigint;
 t:=clock_timestamp();
 PERFORM m46.xlsx_dry_must(v->'bodySha256'=to_jsonb(encode(hash,'hex'))
  AND start_ms BETWEEN ch.snapshot_ms AND ch.snapshot_ms+5000
  AND start_ms-(snap->>'health_observed_ms')::bigint>=0 AND start_ms-(snap->>'health_observed_ms')::bigint<10000
  AND start_ms-m46.xlsx_dry_ms(b.db_date) BETWEEN 0 AND 86400000
  AND finish_ms-m46.xlsx_dry_ms(b.db_date) BETWEEN 0 AND 86400000
  AND (doc->>'elapsedMs')::bigint BETWEEN 0 AND 179999
  AND abs(finish_ms-start_ms-(doc->>'elapsedMs')::bigint)<=1000
  AND m46.xlsx_dry_times(b,start_ms,finish_ms,before_ms,after_ms,t));
 INSERT INTO m46.xlsx_dry_verifier_evidence(job_id,job_version,candidate,body_sha,manifest_sha,probe_after_ms,producer)
 VALUES(b.job_id,b.job_version,v,hash,c.manifest_sha,after_ms,session_user);
 b:=m46.xlsx_dry_current(b.job_id,b.job_version,b.lease_hash);
 PERFORM m46.xlsx_dry_must(m46.xlsx_dry_times(b,start_ms,finish_ms,before_ms,after_ms,clock_timestamp()));
 RETURN true;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_XLSX_DRY_VERIFIER_REFUSED' USING ERRCODE='42501';
END $$;

-- Immutable paired historical dry receipt only; no positive branch, no grant.
-- Fixed negative legacy finalizer and both audit/readback fences are atomic.
CREATE FUNCTION m46.xlsx_dry_close(p_job uuid,p_version integer,p_lease_hash bytea,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE b m46.xlsx_dry_claim_binding%ROWTYPE; r m46.xlsx_dry_raw_evidence%ROWTYPE;
 v m46.xlsx_dry_verifier_evidence%ROWTYPE; h m46.xlsx_dry_health%ROWTYPE;
 ch m46.xlsx_dry_challenge%ROWTYPE; rec m46.xlsx_dry_receipt%ROWTYPE;
 j public.inquiry_source_document_scan_job%ROWTYPE; s public.inquiry_source_document%ROWTYPE;
 i public.inquiry_upload_intent%ROWTYPE; n m46.fixture_corpus%ROWTYPE; c m46.xlsx_dry_corpus%ROWTYPE; outcome record;
 marker m46.xlsx_dry_installation%ROWTYPE; doc jsonb; cal jsonb; t timestamptz;
 duration integer; start_age integer; end_age integer; fp bytea; body jsonb; result jsonb; receipt_hash bytea; close_audit_id uuid;
BEGIN
 PERFORM m46.xlsx_dry_role('raw');
 PERFORM m46.xlsx_dry_must(p_request IS NOT NULL);
 b:=m46.xlsx_dry_current(p_job,p_version,p_lease_hash);
 PERFORM m46.xlsx_dry_must(p_request<>b.claim_request);
 SELECT x.* INTO STRICT r FROM m46.xlsx_dry_raw_evidence x WHERE x.job_id=p_job AND x.job_version=p_version FOR SHARE;
 SELECT x.* INTO STRICT v FROM m46.xlsx_dry_verifier_evidence x WHERE x.job_id=p_job AND x.job_version=p_version FOR SHARE;
 SELECT x.* INTO STRICT ch FROM m46.xlsx_dry_challenge x WHERE x.job_id=p_job AND x.job_version=p_version FOR SHARE;
 SELECT x.* INTO STRICT c FROM m46.xlsx_dry_corpus x WHERE x.fixture_id=b.fixture_id;
 SELECT * INTO STRICT h FROM m46.xlsx_dry_health WHERE singleton;
 doc:=v.candidate->'document'; cal:=v.candidate->'calibration';
 PERFORM m46.xlsx_dry_document_ok(doc,cal,b,c);
 t:=clock_timestamp();
 PERFORM m46.xlsx_dry_must(r.producer='stdu_m46_xlsx_scan_test' AND v.producer='stdu_m46_xlsx_verifier_test'
  AND ch.producer=v.producer AND r.producer<>v.producer AND h.probe_after_ms>greatest(r.probe_after_ms,v.probe_after_ms)
  AND r.body_sha=sha256(convert_to(m46.xlsx_dry_canonical(r.observation-'body_sha256'),'UTF8'))
  AND r.observation->'body_sha256'=to_jsonb(encode(r.body_sha,'hex'))
  AND v.body_sha=sha256(convert_to(m46.xlsx_dry_canonical(v.candidate-'bodySha256'),'UTF8'))
  AND v.candidate->'bodySha256'=to_jsonb(encode(v.body_sha,'hex'))
  AND ch.snapshot_text=m46.xlsx_dry_canonical(v.candidate->'snapshot')
  AND ch.snapshot_sha=sha256(convert_to(ch.snapshot_text,'UTF8'))
  AND v.candidate->'snapshotSha256'=to_jsonb(encode(ch.snapshot_sha,'hex'))
  AND v.manifest_sha=c.manifest_sha
  AND r.observation->'raw_reply'=doc->'originalReply' AND r.observation->'raw_signature'=doc->'originalSignature'
  AND r.recorded_at>=b.claimed_at AND v.recorded_at>=b.claimed_at
  AND r.recorded_at<=t AND v.recorded_at<=t
  AND m46.xlsx_dry_health_ok(h,t) AND t<m46.xlsx_dry_deadline(b));
 start_age:=(r.observation->'start'->>'age_seconds')::integer;
 end_age:=(r.observation->'end'->>'age_seconds')::integer;
 duration:=(r.observation->>'duration_ms')::integer;
 PERFORM m46.xlsx_dry_must(duration BETWEEN 0 AND 179999);
 fp:=sha256(convert_to(m46.xlsx_dry_canonical(jsonb_build_object(
  'jobId',b.job_id::text,'sourceDocumentId',b.document_id::text,'completedJobVersion',b.job_version,
  'leaseTokenHash',encode(b.lease_hash,'hex'),'sourceSha256',encode(b.sha,'hex'),'sourceSizeBytes',b.size_bytes::text,
  'result','SCAN_ERROR','failureCode','ENCRYPTED_OR_UNSCANNABLE','engineVersion',b.engine,
  'signatureDatabaseVersion',b.db_version,'signatureDatabaseDate',m46.xlsx_dry_date(b.db_date),
  'signatureSetFingerprint',encode(b.fingerprint,'hex'),'signatureAgeSeconds',end_age,
  'startReady',true,'endReady',true,'scanDurationMs',duration)),'UTF8'));
 -- Last pre-finalizer recheck after all evidence reads and CPU work.
 b:=m46.xlsx_dry_current(b.job_id,b.job_version,b.lease_hash);
 SELECT * INTO STRICT outcome FROM public.inquiry_scan_finalize(p_job,p_version,p_lease_hash,'SCAN_ERROR','ENCRYPTED_OR_UNSCANNABLE',
  b.sha,b.size_bytes,b.engine,b.db_version,b.db_date,b.fingerprint,start_age,true,b.engine,b.db_version,b.db_date,b.fingerprint,end_age,true,
  duration,fp,p_request);
 PERFORM m46.xlsx_dry_must(outcome.job_status='STOPPED' AND outcome.source_state='SCAN_ERROR'
  AND outcome.job_version=p_version+1 AND NOT outcome.replayed);
 close_audit_id:=m46.xlsx_dry_close_audit(b.document_id,p_version+1,p_request);
 t:=clock_timestamp();
 body:=jsonb_build_object('schema','m46-xlsx-literal-db-dry-receipt-v1','authority','NONE','profile','XLSX-TEXT-1-LITERAL-1','policy','spec-processing-v1',
  'positiveAdmission',false,'databaseProof',true,'genuineScannerEvidence',b.mode='GENUINE',
  'outcome',CASE WHEN b.fixture_id='av-control' THEN 'REFUSED_LITERAL_DETECTION_DRY_ONLY' ELSE 'OBSERVED_NO_DETECTION_DRY_ONLY' END,
  'installation_run',b.installation_run::text,'mode',b.mode,'claim_request',b.claim_request::text,'close_request',p_request::text,
  'claim_audit_id',b.claim_audit_id::text,'close_audit_id',close_audit_id::text,'job_id',b.job_id::text,'document_id',b.document_id::text,
  'inquiry_id',b.inquiry_id::text,'upload_intent_id',b.upload_intent_id::text,'fixture_id',b.fixture_id,
  'source_sha256',encode(b.sha,'hex'),'source_size',b.size_bytes,'source_mime',b.source_mime,
  'raw_body_sha256',encode(r.body_sha,'hex'),'verifier_body_sha256',encode(v.body_sha,'hex'),'snapshot_sha256',encode(ch.snapshot_sha,'hex'),
  'manifest_sha256',encode(c.manifest_sha,'hex'),'projection_sha256',encode(c.projection_sha,'hex'),'occurrence_inventory_sha256',encode(c.occurrence_inventory_sha,'hex'),
  'negative_generation',b.negative_generation,'corpus_generation',b.corpus_generation,'health_epoch',b.health_epoch,
  'scanner_instance',b.scanner_instance,'scanner_engine',b.engine,'scanner_db_version',b.db_version,'scanner_db_date',m46.xlsx_dry_date(b.db_date),
  'scanner_fingerprint',encode(b.fingerprint,'hex'),'old_job_version',p_version-1,
  'completed_job_version',p_version,'current_job_version',outcome.job_version,
  'job_status','STOPPED','source_state','SCAN_ERROR','claimed_ms',m46.xlsx_dry_ms(b.claimed_at),
  'lease_expires_ms',m46.xlsx_dry_ms(b.lease_expires_at),'deadline_ms',m46.xlsx_dry_ms(m46.xlsx_dry_deadline(b)),
  'closed_at_ms',m46.xlsx_dry_ms(t),'raw_reply',r.observation->'raw_reply','raw_signature',r.observation->'raw_signature','raw_stream_id',3,
  'document',doc,'calibration',cal);
 receipt_hash:=sha256(convert_to(m46.xlsx_dry_canonical(body),'UTF8'));
 result:=body||jsonb_build_object('receipt_sha256',encode(receipt_hash,'hex'));
 INSERT INTO m46.xlsx_dry_receipt(job_id,job_version,receipt,receipt_sha,closed_at)
 VALUES(p_job,p_version,result,receipt_hash,t);
 -- Old finalizer cleared lease. Re-read all still-held facts, audit rows,
 -- receipt and current clock AFTER any finalizer/audit/index/insert wait.
 SELECT x.* INTO STRICT j FROM public.inquiry_source_document_scan_job x WHERE x.id=p_job;
 SELECT x.* INTO STRICT s FROM public.inquiry_source_document x WHERE x.id=b.document_id;
 SELECT x.* INTO STRICT i FROM public.inquiry_upload_intent x WHERE x.id=b.upload_intent_id;
 SELECT x.* INTO STRICT n FROM m46.fixture_corpus x WHERE x.sha=b.sha AND x.size_bytes=b.size_bytes AND x.profile='NEGATIVE-SCAN-1';
 SELECT x.* INTO STRICT c FROM m46.xlsx_dry_corpus x WHERE x.fixture_id=b.fixture_id;
 SELECT * INTO STRICT h FROM m46.xlsx_dry_health WHERE singleton;
 SELECT x.* INTO STRICT rec FROM m46.xlsx_dry_receipt x WHERE x.job_id=p_job AND x.job_version=p_version;
 marker:=m46.xlsx_dry_marker();
 PERFORM m46.xlsx_dry_must(m46.xlsx_dry_claim_audit(b.job_id,p_version,b.claim_request)=b.claim_audit_id
   AND m46.xlsx_dry_close_audit(b.document_id,p_version+1,p_request)=close_audit_id
   AND rec.receipt=result AND rec.receipt_sha=receipt_hash AND rec.closed_at=t
   AND sha256(convert_to(m46.xlsx_dry_canonical(rec.receipt-'receipt_sha256'),'UTF8'))=rec.receipt_sha);
 t:=clock_timestamp();
 PERFORM m46.xlsx_dry_must(t>=b.claimed_at AND t<m46.xlsx_dry_deadline(b)
  AND j.status='STOPPED' AND j.failure_code='ENCRYPTED_OR_UNSCANNABLE' AND j.version=p_version+1 AND j.attempt_count=1
  AND j.completed_job_version=p_version AND j.completed_lease_token_hash=p_lease_hash AND j.finalize_fingerprint=fp
  AND j.lease_token_hash IS NULL AND j.lease_expires_at IS NULL AND s.safety_state='SCAN_ERROR'
  AND m46.xlsx_dry_source_ok(j,s,i) AND s.id=b.document_id AND s.inquiry_id=b.inquiry_id AND s.upload_intent_id=b.upload_intent_id
  AND s.storage_key=b.storage_key AND s.sha256=b.sha AND s.size_bytes=b.size_bytes AND s.detected_mime_type=b.source_mime
  AND j.completed_at>=b.claimed_at AND j.completed_at<m46.xlsx_dry_deadline(b) AND j.completed_at<=t
  AND marker.installation_run=b.installation_run AND marker.mode=b.mode
  AND n.enabled AND n.generation=b.negative_generation AND c.enabled AND c.generation=b.corpus_generation
  AND c.sha=b.sha AND c.size_bytes=b.size_bytes
  AND m46.xlsx_dry_health_ok(h,t) AND h.epoch=b.health_epoch AND h.instance=b.scanner_instance
  AND h.engine=b.engine AND h.db_version=b.db_version AND h.db_date=b.db_date AND h.fingerprint=b.fingerprint
  AND h.probe_after_ms>greatest(r.probe_after_ms,v.probe_after_ms)
  AND m46.xlsx_dry_no_authority(p_job,b.document_id));
 -- Last SQL clock fence is NOT a commit proof; independent host readback is mandatory.
 PERFORM m46.xlsx_dry_must(clock_timestamp()<m46.xlsx_dry_deadline(b)
  AND m46.xlsx_dry_health_ok(h,clock_timestamp()));
 RETURN result;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_XLSX_DRY_CLOSE_REFUSED' USING ERRCODE='42501';
END $$;
DO $$
DECLARE c m46.xlsx_dry_corpus%ROWTYPE; mem jsonb; occ jsonb; p text;
BEGIN
 PERFORM m46.xlsx_dry_must((SELECT count(*) FROM m46.xlsx_dry_corpus)=3
  AND (SELECT count(*) FROM m46.xlsx_dry_expected_member)=20
  AND (SELECT count(*) FROM m46.xlsx_dry_expected_occurrence)=96);
 FOR c IN SELECT * FROM m46.xlsx_dry_corpus LOOP
  p:=CASE c.fixture_id
   WHEN 'e2e07-store' THEN '49395d71f336428ca9dff0f4f75792723fc0a2ae4178af49e3187b33b486a7df'
   WHEN 'e2e07-deflate' THEN '0e75ec040bf6371e313dab765ce26d4aa5c3d6a6ce037d8773d90b9599bf7371'
   WHEN 'av-control' THEN '82662acfeee9e664f4bfe7eceacfc1cea8b2205e9f6b882b0f5868bd65dc7e81'
  END;
  SELECT jsonb_agg(x.metadata ORDER BY x.index) INTO mem FROM m46.xlsx_dry_expected_member x WHERE x.fixture_id=c.fixture_id;
  SELECT jsonb_agg(x.metadata ORDER BY x.ordinal) INTO occ FROM m46.xlsx_dry_expected_occurrence x WHERE x.fixture_id=c.fixture_id;
  PERFORM m46.xlsx_dry_must(jsonb_array_length(mem)=c.members AND jsonb_array_length(occ)=c.occurrences
   AND encode(sha256(convert_to(m46.xlsx_dry_canonical(mem),'UTF8')),'hex')=p
   AND sha256(convert_to(m46.xlsx_dry_canonical(occ),'UTF8'))=c.occurrence_inventory_sha
   AND (SELECT sum((v->>'literalSize')::integer) FROM jsonb_array_elements(occ) AS a(v))=c.literal_bytes
   AND NOT c.enabled AND c.generation=1);
 END LOOP;
END $$;

-- The installer owns exclusively these new names. No ordinary functions,
-- schema gates or grants are rewritten and no login owns any new object.
DO $$
DECLARE f record;
BEGIN
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='m46' AND p.proname LIKE 'xlsx_dry_%' LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO stdu_m46_xlsx_dry_owner',f.signature);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,stdu_m46_xlsx_dry_raw,stdu_m46_xlsx_dry_verifier,stdu_m46_xlsx_dry_monitor',f.signature);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION m46.xlsx_dry_claim(uuid,bytea,uuid),m46.xlsx_dry_record_raw(text),
 m46.xlsx_dry_close(uuid,integer,bytea,uuid) TO stdu_m46_xlsx_dry_raw;
GRANT EXECUTE ON FUNCTION m46.xlsx_dry_snapshot(uuid),m46.xlsx_dry_record_verifier(text,bigint) TO stdu_m46_xlsx_dry_verifier;
GRANT EXECUTE ON FUNCTION m46.xlsx_dry_note_health(boolean,text,text,text,timestamptz,bytea,bigint,bigint) TO stdu_m46_xlsx_dry_monitor;
GRANT EXECUTE ON FUNCTION m46.xlsx_dry_identity() TO stdu_m46_xlsx_dry_raw,stdu_m46_xlsx_dry_verifier,stdu_m46_xlsx_dry_monitor;
COMMIT;
