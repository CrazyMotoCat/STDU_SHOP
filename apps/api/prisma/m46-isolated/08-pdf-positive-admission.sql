-- 08: explicitly authorized sealed synthetic PDF-TEXT-1 positive scan ONLY.
-- Separate installation after 01--05; never install dry 06, handoff 07 or
-- ordinary migrations here. No generic CSV/negative reader or processing grant.
BEGIN;
DO $$
BEGIN
 IF current_database() <> 'stdu_m46_isolated' OR session_user<>'postgres' OR current_user<>'postgres'
    OR current_setting('stdu.m46_isolated',true) IS DISTINCT FROM 'reviewed-synthetic'
    OR current_setting('stdu.m46_pdf_positive',true) IS DISTINCT FROM 'sealed-synthetic-v1'
    OR to_regclass('m46.pdf_dry_corpus') IS NOT NULL OR to_regclass('m46.technical_handoff') IS NOT NULL
    OR to_regclass('m46.pdf_positive_corpus') IS NOT NULL
    OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname LIKE 'stdu_m46_pdf_%')
    OR EXISTS(SELECT 1 FROM public.inquiry_source_document)
    OR EXISTS(SELECT 1 FROM m46.profile_proof)
    OR EXISTS(SELECT 1 FROM m46.processing_grant)
 THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_INSTALLATION_REFUSED'; END IF;
END $$;
CREATE ROLE stdu_m46_pdf_positive_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stdu_m46_pdf_positive_raw NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stdu_m46_pdf_positive_verifier NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stdu_m46_pdf_positive_monitor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public,m46 TO stdu_m46_pdf_positive_owner;
GRANT USAGE ON SCHEMA m46 TO stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
GRANT SELECT ON public.inquiry_source_document_scan_job,public.inquiry_source_document,
 public.inquiry_upload_intent,public.inquiry,m46.fixture_corpus TO stdu_m46_pdf_positive_owner;
-- Fixed definer only, no owner login or membership grants.
GRANT UPDATE(status,attempt_count,version,lease_token_hash,lease_expires_at,failure_code,
 engine_version,signature_database_version,signature_database_date,signature_set_fingerprint,
 completed_job_version,completed_lease_token_hash,finalize_fingerprint,last_scan_duration_ms,
 completed_at,last_attempt_at,updated_at) ON public.inquiry_source_document_scan_job TO stdu_m46_pdf_positive_owner;
GRANT UPDATE(safety_state) ON public.inquiry_source_document TO stdu_m46_pdf_positive_owner;
GRANT UPDATE(id) ON public.inquiry_upload_intent TO stdu_m46_pdf_positive_owner;
GRANT INSERT ON public.audit_event TO stdu_m46_pdf_positive_owner;

CREATE TABLE m46.pdf_positive_corpus(
 fixture_id text PRIMARY KEY, sha bytea NOT NULL UNIQUE CHECK(octet_length(sha)=32),
 size_bytes bigint NOT NULL CHECK(size_bytes BETWEEN 1 AND 1048576),
 pages integer NOT NULL CHECK(pages BETWEEN 1 AND 16),
 streams integer NOT NULL CHECK(streams BETWEEN 1 AND 32),
 enabled boolean NOT NULL DEFAULT false, generation bigint NOT NULL DEFAULT 1 CHECK(generation BETWEEN 1 AND 9007199254740991),
 CHECK((fixture_id='pdf-text-1-two-pages-v1' AND size_bytes=967 AND pages=2 AND streams=2
         AND sha=decode('93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1','hex'))
    OR (fixture_id='pdf-text-1-sixteen-pages-v1' AND size_bytes=8351 AND pages=16 AND streams=32
         AND sha=decode('4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50','hex')))
);
INSERT INTO m46.pdf_positive_corpus(fixture_id,sha,size_bytes,pages,streams) VALUES
 ('pdf-text-1-two-pages-v1',decode('93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1','hex'),967,2,2),
 ('pdf-text-1-sixteen-pages-v1',decode('4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50','hex'),8351,16,32);
CREATE TABLE m46.pdf_positive_expected_stream(
 fixture_id text NOT NULL REFERENCES m46.pdf_positive_corpus(fixture_id), ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),
 object_id integer NOT NULL CHECK(object_id BETWEEN 1 AND 256), page integer NOT NULL CHECK(page BETWEEN 1 AND 16),
 raw_offset integer NOT NULL CHECK(raw_offset>=0), raw_size integer NOT NULL CHECK(raw_size BETWEEN 1 AND 262144),
 raw_sha bytea NOT NULL CHECK(octet_length(raw_sha)=32), decoded_size integer NOT NULL CHECK(decoded_size BETWEEN 1 AND 262144),
 decoded_sha bytea NOT NULL CHECK(octet_length(decoded_sha)=32), PRIMARY KEY(fixture_id,ordinal), UNIQUE(fixture_id,object_id)
);
-- Independent sealed synthetic recipes only. No original or decoded text stored.
INSERT INTO m46.pdf_positive_expected_stream(fixture_id,ordinal,object_id,page,raw_offset,raw_size,raw_sha,decoded_size,decoded_sha) VALUES
 ('pdf-text-1-two-pages-v1',1,5,1,355,88,decode('056d55b6edb3e88a9627daa883000a529db7bafe0eee4ed6ffcce53ca0d16a59','hex'),88,decode('056d55b6edb3e88a9627daa883000a529db7bafe0eee4ed6ffcce53ca0d16a59','hex')),
 ('pdf-text-1-two-pages-v1',2,7,2,640,86,decode('1b9e75a25334749b23191c1fbcbc2762cd58ee8486b185f8eea8a02efecd2eb4','hex'),88,decode('8606fb8da35d4a20b8ead71298e9a6a3326ef34338d4fcd339d27a654b5b6ac3','hex')),
 ('pdf-text-1-sixteen-pages-v1',1,5,1,462,88,decode('056d55b6edb3e88a9627daa883000a529db7bafe0eee4ed6ffcce53ca0d16a59','hex'),88,decode('056d55b6edb3e88a9627daa883000a529db7bafe0eee4ed6ffcce53ca0d16a59','hex')),
 ('pdf-text-1-sixteen-pages-v1',2,6,1,621,86,decode('8345f25a2b8ee850cf911b49057ac8d50e4508414f73e360d59258750ceba07c','hex'),88,decode('2e765ac50550779eee3134a3511a9302f747281ddd9ba24a040e35ff887a08c3','hex')),
 ('pdf-text-1-sixteen-pages-v1',3,8,2,912,86,decode('1b9e75a25334749b23191c1fbcbc2762cd58ee8486b185f8eea8a02efecd2eb4','hex'),88,decode('8606fb8da35d4a20b8ead71298e9a6a3326ef34338d4fcd339d27a654b5b6ac3','hex')),
 ('pdf-text-1-sixteen-pages-v1',4,9,2,1048,88,decode('4dbe8ec7a517a0ffa1b465520148fee407b21c97be00b6b187694b6641b8c782','hex'),88,decode('4dbe8ec7a517a0ffa1b465520148fee407b21c97be00b6b187694b6641b8c782','hex')),
 ('pdf-text-1-sixteen-pages-v1',5,11,3,1324,88,decode('b34bb5b39f5dab43b438cf8eff718344010ad9b73b23bd278c87248b0a97359c','hex'),88,decode('b34bb5b39f5dab43b438cf8eff718344010ad9b73b23bd278c87248b0a97359c','hex')),
 ('pdf-text-1-sixteen-pages-v1',6,12,3,1484,86,decode('fa25a77d57aa302c621f655ce10af460a01ea22a774f06b9df90aadb01047236','hex'),88,decode('eaa14a96f2c666bd2a45e1a9ae5ff532824e193ed9d1b0a43b1f1df0998a6485','hex')),
 ('pdf-text-1-sixteen-pages-v1',7,14,4,1779,86,decode('a109dec12a22522d25c4ee00387555d7e69902378a505616f73837be98600e9b','hex'),88,decode('bf7af0e2b20a715636e7a94927b71f88f819f7e5dc9c9b2da571119a6b9dcd68','hex')),
 ('pdf-text-1-sixteen-pages-v1',8,15,4,1916,88,decode('7d02f007599dd2dc897acb01990c43571c4fd8223c71ea24b753f07a627b39af','hex'),88,decode('7d02f007599dd2dc897acb01990c43571c4fd8223c71ea24b753f07a627b39af','hex')),
 ('pdf-text-1-sixteen-pages-v1',9,17,5,2192,88,decode('1d391f1579fe7860ca04cc62a45a665f7757740787a4fa8c6d7102f05d7a0186','hex'),88,decode('1d391f1579fe7860ca04cc62a45a665f7757740787a4fa8c6d7102f05d7a0186','hex')),
 ('pdf-text-1-sixteen-pages-v1',10,18,5,2352,86,decode('09b4498713ec568572d191329f6d84e9e80f64757a172316258fde2c66f74fd5','hex'),88,decode('392b108dea8f744cd8374f27e4eb97f859289c14fbcfbac5c3dd318a1c30a18a','hex')),
 ('pdf-text-1-sixteen-pages-v1',11,20,6,2647,86,decode('92f9d9fe634b039b6a0500374d0a872fb228414832d6e69fd6c5abed872fbcc6','hex'),88,decode('dee8a360f7f8d4442366d18fe30d30df55d0f72dfd720e19c370c9c8b296b13d','hex')),
 ('pdf-text-1-sixteen-pages-v1',12,21,6,2784,88,decode('8ac1d204b6cd231350dae2bfbf2483e21d6e6452e6bcee54691a00fbc399c013','hex'),88,decode('8ac1d204b6cd231350dae2bfbf2483e21d6e6452e6bcee54691a00fbc399c013','hex')),
 ('pdf-text-1-sixteen-pages-v1',13,23,7,3060,88,decode('d2ef1038f96621b12a3db3d9726bf01c5ea8cd883a9d4c69dc9c4e01e7b1127e','hex'),88,decode('d2ef1038f96621b12a3db3d9726bf01c5ea8cd883a9d4c69dc9c4e01e7b1127e','hex')),
 ('pdf-text-1-sixteen-pages-v1',14,24,7,3220,86,decode('12cec31ffe4b125d9d6ae4e8ddde059709585dbf1cb2c2ace95335969eb08cb0','hex'),88,decode('7e074e3b52e7d14f198c1d0f9a5c8699e9f0ad81a57974c7baebf1c6b3dd642b','hex')),
 ('pdf-text-1-sixteen-pages-v1',15,26,8,3515,86,decode('b47694fb3ca1f620b2654b450e329fa05f222c9595f29a845f0e6907afcd3524','hex'),88,decode('b701acc96363df2643d0ebd87ef5734a37e9c4afa4692ce51f82c5270ecf389b','hex')),
 ('pdf-text-1-sixteen-pages-v1',16,27,8,3652,88,decode('f2eea0375826e72b22b8fff103f8d0ec5eb3b3201592c5e66583d4c7e1c787b1','hex'),88,decode('f2eea0375826e72b22b8fff103f8d0ec5eb3b3201592c5e66583d4c7e1c787b1','hex')),
 ('pdf-text-1-sixteen-pages-v1',17,29,9,3928,88,decode('7864f156a3cfff56512c87e8807b8ce532223b3bac834b0ae847ed5a05150998','hex'),88,decode('7864f156a3cfff56512c87e8807b8ce532223b3bac834b0ae847ed5a05150998','hex')),
 ('pdf-text-1-sixteen-pages-v1',18,30,9,4088,87,decode('f1fe7dff1b0730485971b8fdb31c44f058fd0f5d4dd210c473dac06fd72f0fba','hex'),89,decode('26c9867f885045911ccb38b012e2085befee8b8f27e48f034d0fe1f8d2fa3ca1','hex')),
 ('pdf-text-1-sixteen-pages-v1',19,32,10,4384,87,decode('74f377f0fd577af5b634ab52265ef53e27e87db2e5c79db09cc6a8cbaa3bb87a','hex'),89,decode('70214ccd83ea4c5bf67a7622076253c277e794c168bf3b947a3c42e031d31d6f','hex')),
 ('pdf-text-1-sixteen-pages-v1',20,33,10,4522,89,decode('b7342e46a15b012beec546284e8ccfe7d41426d428a2d320d65c728d2e9c914f','hex'),89,decode('b7342e46a15b012beec546284e8ccfe7d41426d428a2d320d65c728d2e9c914f','hex')),
 ('pdf-text-1-sixteen-pages-v1',21,35,11,4799,89,decode('9dd0ce75da61380962b57b4db3dc339142aa7e8747a7542560de992daf6adf22','hex'),89,decode('9dd0ce75da61380962b57b4db3dc339142aa7e8747a7542560de992daf6adf22','hex')),
 ('pdf-text-1-sixteen-pages-v1',22,36,11,4960,87,decode('c12e9511f4bde02cb1667e4a389c736e529760ec1c070f0a74a8d11f08dd1b67','hex'),89,decode('623e770a6bda1ae0c8f8ce05327461b837a26c225ccc83280889401466514c03','hex')),
 ('pdf-text-1-sixteen-pages-v1',23,38,12,5256,87,decode('cf6aa61ff5626da05ba245e2fc755997dc8dcda864a4e88ac4087c146783faff','hex'),89,decode('7ab9d363920874d834337f5fefd13227f58f6db5398c315ca7b65e0ea5a8e0c1','hex')),
 ('pdf-text-1-sixteen-pages-v1',24,39,12,5394,89,decode('feb34f665c0b704035d7626d8268b3645cdee9994a459e127892bacc4ba0448b','hex'),89,decode('feb34f665c0b704035d7626d8268b3645cdee9994a459e127892bacc4ba0448b','hex')),
 ('pdf-text-1-sixteen-pages-v1',25,41,13,5671,89,decode('0d153cf2db29ff9d8fa5b19f52dbe4c9d51602dcc63e7886605cccd69b0dcd9d','hex'),89,decode('0d153cf2db29ff9d8fa5b19f52dbe4c9d51602dcc63e7886605cccd69b0dcd9d','hex')),
 ('pdf-text-1-sixteen-pages-v1',26,42,13,5832,87,decode('e243f06e541766af2377d4b9df911fcf9ab0e6e0e8d7dc5dfc602dae8f62c524','hex'),89,decode('bb2c12f230f4ccb6582e594d83532408d1ba613d2d7d9818b92ee02c410c6e69','hex')),
 ('pdf-text-1-sixteen-pages-v1',27,44,14,6128,87,decode('9b7680c6ceaa00d8a55c65d433d80ea8a99cdf4759a8d830ecba7281c551f844','hex'),89,decode('e67cd0d4247b12e451b8d7fff4aa37d5f26110f31480e635ecc185c576ff4930','hex')),
 ('pdf-text-1-sixteen-pages-v1',28,45,14,6266,89,decode('8f6458ac0f551e06445231b14366a5537f3e505012835092ed6ab98c3cf115d5','hex'),89,decode('8f6458ac0f551e06445231b14366a5537f3e505012835092ed6ab98c3cf115d5','hex')),
 ('pdf-text-1-sixteen-pages-v1',29,47,15,6543,89,decode('b1da1e78d036f692bca4bee11588adf00493196f646f49f36a8356d0906a4337','hex'),89,decode('b1da1e78d036f692bca4bee11588adf00493196f646f49f36a8356d0906a4337','hex')),
 ('pdf-text-1-sixteen-pages-v1',30,48,15,6704,87,decode('188a691ff2dad5911658cc2e7fd2e3dee0691ad6eb1896bb1467c1e08a03f138','hex'),89,decode('0403b305c5449f56519be6c2744a2f967c8cf4f6c55ac13e70e7dd30c809ba59','hex')),
 ('pdf-text-1-sixteen-pages-v1',31,50,16,7000,87,decode('935ffcb6b2cffb8ff313f572c7ace19b719a11ea7df7318958ac7e2bdfe45797','hex'),89,decode('5ecb117757a89163c1a259f8ebac6d79d503adaf4b3ba5407486562ca137f193','hex')),
 ('pdf-text-1-sixteen-pages-v1',32,51,16,7138,89,decode('6a6a879c04fde5e88b14ce7fa7edbc84206d28004b8a1d63dc4a3007a186b71d','hex'),89,decode('6a6a879c04fde5e88b14ce7fa7edbc84206d28004b8a1d63dc4a3007a186b71d','hex'));
CREATE FUNCTION m46.pdf_positive_rotate_corpus() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (OLD.fixture_id,OLD.sha,OLD.size_bytes,OLD.pages,OLD.streams,OLD.generation)
    IS DISTINCT FROM (NEW.fixture_id,NEW.sha,NEW.size_bytes,NEW.pages,NEW.streams,NEW.generation)
 THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_IMMUTABLE'; END IF;
 IF OLD.enabled IS DISTINCT FROM NEW.enabled THEN NEW.generation:=OLD.generation+1; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER pdf_positive_corpus_rotate BEFORE UPDATE ON m46.pdf_positive_corpus FOR EACH ROW EXECUTE FUNCTION m46.pdf_positive_rotate_corpus();
CREATE TRIGGER pdf_positive_corpus_delete BEFORE DELETE ON m46.pdf_positive_corpus FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history();
CREATE TRIGGER pdf_positive_corpus_truncate BEFORE TRUNCATE ON m46.pdf_positive_corpus FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate();

CREATE TABLE m46.pdf_positive_health(
 singleton boolean PRIMARY KEY CHECK(singleton), ready boolean NOT NULL DEFAULT false,
 epoch bigint NOT NULL DEFAULT 1 CHECK(epoch BETWEEN 1 AND 9007199254740991),
 observed_at timestamptz NOT NULL DEFAULT clock_timestamp(), instance text, engine text, db_version text,
 db_date timestamptz, fingerprint bytea, probe_before_ms bigint, probe_after_ms bigint,
 CHECK(NOT ready OR (instance IS NOT NULL AND engine='ClamAV 1.4.7' AND db_version IS NOT NULL
       AND db_date IS NOT NULL AND octet_length(fingerprint)=32 AND probe_before_ms<probe_after_ms))
);
INSERT INTO m46.pdf_positive_health(singleton) VALUES(true);
CREATE TABLE m46.pdf_positive_claim_binding(
 job_id uuid NOT NULL REFERENCES public.inquiry_source_document_scan_job(id), job_version integer NOT NULL CHECK(job_version>0),
 lease_hash bytea NOT NULL UNIQUE CHECK(octet_length(lease_hash)=32),
 document_id uuid NOT NULL REFERENCES public.inquiry_source_document(id), inquiry_id uuid NOT NULL REFERENCES public.inquiry(id),
 fixture_id text NOT NULL REFERENCES m46.pdf_positive_corpus(fixture_id),
 sha bytea NOT NULL CHECK(octet_length(sha)=32), size_bytes bigint NOT NULL CHECK(size_bytes BETWEEN 1 AND 1048576),
 corpus_generation bigint NOT NULL CHECK(corpus_generation>0),
 health_epoch bigint NOT NULL CHECK(health_epoch>0), scanner_instance text NOT NULL,
 engine text NOT NULL CHECK(engine='ClamAV 1.4.7'), db_version text NOT NULL, db_date timestamptz NOT NULL,
 fingerprint bytea NOT NULL CHECK(octet_length(fingerprint)=32),
 claimed_at timestamptz NOT NULL, lease_expires_at timestamptz NOT NULL,
 producer name NOT NULL CHECK(producer='stdu_m46_pdf_pos_scan_test'),
 PRIMARY KEY(job_id,job_version), CHECK(lease_expires_at=claimed_at+interval '240 seconds')
);
CREATE TABLE m46.pdf_positive_stream_access(
 job_id uuid NOT NULL, job_version integer NOT NULL, authorized_at timestamptz NOT NULL,
 PRIMARY KEY(job_id,job_version), FOREIGN KEY(job_id,job_version) REFERENCES m46.pdf_positive_claim_binding(job_id,job_version)
);
CREATE TABLE m46.pdf_positive_challenge(
 job_id uuid NOT NULL, job_version integer NOT NULL, snapshot_ms bigint NOT NULL,
 snapshot_text text NOT NULL CHECK(octet_length(snapshot_text) BETWEEN 1 AND 4096),
 snapshot_sha bytea NOT NULL CHECK(octet_length(snapshot_sha)=32),
 producer name NOT NULL CHECK(producer='stdu_m46_pdf_pos_verifier_test'),
 PRIMARY KEY(job_id,job_version), FOREIGN KEY(job_id,job_version) REFERENCES m46.pdf_positive_claim_binding(job_id,job_version)
);
CREATE TABLE m46.pdf_positive_raw_evidence(
 job_id uuid NOT NULL, job_version integer NOT NULL, observation jsonb NOT NULL,
 body_sha bytea NOT NULL CHECK(octet_length(body_sha)=32), probe_after_ms bigint NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 producer name NOT NULL CHECK(producer='stdu_m46_pdf_pos_scan_test'),
 PRIMARY KEY(job_id,job_version), FOREIGN KEY(job_id,job_version) REFERENCES m46.pdf_positive_claim_binding(job_id,job_version)
);
CREATE TABLE m46.pdf_positive_verifier_evidence(
 job_id uuid NOT NULL, job_version integer NOT NULL, candidate jsonb NOT NULL,
 body_sha bytea NOT NULL CHECK(octet_length(body_sha)=32), manifest_sha bytea NOT NULL CHECK(octet_length(manifest_sha)=32),
 probe_after_ms bigint NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 producer name NOT NULL CHECK(producer='stdu_m46_pdf_pos_verifier_test'),
 PRIMARY KEY(job_id,job_version), FOREIGN KEY(job_id,job_version) REFERENCES m46.pdf_positive_challenge(job_id,job_version)
);
CREATE TABLE m46.pdf_positive_receipt(
 job_id uuid NOT NULL, job_version integer NOT NULL, receipt jsonb NOT NULL CHECK(receipt->>'authority'='SEALED_PDF_SCAN_ONLY'),
 receipt_sha bytea NOT NULL CHECK(octet_length(receipt_sha)=32), closed_at timestamptz NOT NULL,
 PRIMARY KEY(job_id,job_version), FOREIGN KEY(job_id,job_version) REFERENCES m46.pdf_positive_raw_evidence(job_id,job_version),
 FOREIGN KEY(job_id,job_version) REFERENCES m46.pdf_positive_verifier_evidence(job_id,job_version)
);
DO $$
DECLARE n text;
BEGIN
 FOREACH n IN ARRAY ARRAY['pdf_positive_expected_stream','pdf_positive_claim_binding','pdf_positive_stream_access','pdf_positive_challenge',
  'pdf_positive_raw_evidence','pdf_positive_verifier_evidence','pdf_positive_receipt'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON m46.%I FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history()',n||'_immutable',n);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON m46.%I FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate()',n||'_no_truncate',n);
 END LOOP;
 FOREACH n IN ARRAY ARRAY['pdf_positive_corpus','pdf_positive_expected_stream','pdf_positive_health','pdf_positive_claim_binding','pdf_positive_stream_access','pdf_positive_challenge',
  'pdf_positive_raw_evidence','pdf_positive_verifier_evidence','pdf_positive_receipt'] LOOP
  EXECUTE format('ALTER TABLE m46.%I OWNER TO stdu_m46_pdf_positive_owner',n);
  EXECUTE format('REVOKE ALL ON TABLE m46.%I FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor',n);
 END LOOP;
END $$;

CREATE FUNCTION m46.pdf_positive_must(ok boolean) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_REFUSED' USING ERRCODE='42501'; END IF; END $$;
CREATE FUNCTION m46.pdf_positive_ms(t timestamptz) RETURNS bigint LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT floor(extract(epoch FROM t)*1000)::bigint
$$;
CREATE FUNCTION m46.pdf_positive_date(t timestamptz) RETURNS text LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT to_char(t AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;
CREATE FUNCTION m46.pdf_positive_fingerprint(en text,ver text,d timestamptz) RETURNS bytea LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT sha256(convert_to('["'||en||'","'||ver||'","'||m46.pdf_positive_date(d)||'"]','UTF8'))
$$;
-- Bounded canonical JSON for the closed ASCII/int-only evidence shapes.
CREATE FUNCTION m46.pdf_positive_canonical(value jsonb, depth integer DEFAULT 0) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE kind text; out_text text;
BEGIN
 PERFORM m46.pdf_positive_must(value IS NOT NULL AND depth BETWEEN 0 AND 12);
 kind:=jsonb_typeof(value);
 IF kind='object' THEN
  PERFORM m46.pdf_positive_must((SELECT count(*) FROM jsonb_object_keys(value))<=64);
  SELECT '{'||coalesce(string_agg(to_jsonb(k)::text||':'||m46.pdf_positive_canonical(v,depth+1),',' ORDER BY k COLLATE "C"),'')||'}'
   INTO out_text FROM jsonb_each(value) AS e(k,v);
 ELSIF kind='array' THEN
  PERFORM m46.pdf_positive_must(jsonb_array_length(value)<=64);
  SELECT '['||coalesce(string_agg(m46.pdf_positive_canonical(v,depth+1),',' ORDER BY o),'')||']'
   INTO out_text FROM jsonb_array_elements(value) WITH ORDINALITY AS e(v,o);
 ELSIF kind='string' THEN
  PERFORM m46.pdf_positive_must((value#>>'{}') COLLATE "C" ~ '^[ -~]*$');
  out_text:=value::text;
 ELSIF kind='number' THEN
  PERFORM m46.pdf_positive_must(value::text ~ '^(0|[1-9][0-9]{0,15})$' AND (value::text)::numeric<=9007199254740991);
  out_text:=value::text;
 ELSIF kind IN ('boolean','null') THEN out_text:=value::text;
 ELSE RAISE EXCEPTION 'M46_PDF_POSITIVE_REFUSED' USING ERRCODE='42501'; END IF;
 RETURN out_text;
END $$;
CREATE FUNCTION m46.pdf_positive_parse(p_text text,p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jsonb;
BEGIN
 PERFORM m46.pdf_positive_must(octet_length(p_text) BETWEEN 1 AND p_limit AND p_text COLLATE "C" ~ '^[ -~]+$');
 j:=p_text::jsonb;
 -- Exact round trip denies duplicate keys, alternate numeric spellings,
 -- whitespace, non-ASCII and non-canonical input before trust comparisons.
 PERFORM m46.pdf_positive_must(jsonb_typeof(j)='object' AND m46.pdf_positive_canonical(j)=p_text);
 RETURN j;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_REFUSED' USING ERRCODE='42501';
END $$;
CREATE FUNCTION m46.pdf_positive_keys(j jsonb,keys text[]) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN jsonb_typeof(j)='object' THEN j ?& keys AND (SELECT count(*) FROM jsonb_object_keys(j))=cardinality(keys) ELSE false END
$$;
CREATE FUNCTION m46.pdf_positive_role(action text) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE expected name; own_group name;
BEGIN
 CASE action
 WHEN 'raw' THEN expected:='stdu_m46_pdf_pos_scan_test'; own_group:='stdu_m46_pdf_positive_raw';
 WHEN 'verifier' THEN expected:='stdu_m46_pdf_pos_verifier_test'; own_group:='stdu_m46_pdf_positive_verifier';
 WHEN 'monitor' THEN expected:='stdu_m46_pdf_pos_monitor_test'; own_group:='stdu_m46_pdf_positive_monitor';
 ELSE PERFORM m46.pdf_positive_must(false); END CASE;
 PERFORM m46.pdf_positive_must(session_user=expected AND pg_has_role(session_user,own_group,'MEMBER')
  AND pg_has_role(session_user,own_group,'USAGE') AND NOT pg_has_role(session_user,own_group,'SET')
  AND NOT EXISTS(SELECT 1 FROM (VALUES ('stdu_m46_pdf_positive_raw'),('stdu_m46_pdf_positive_verifier'),
    ('stdu_m46_pdf_positive_monitor'),('stdu_m46_pdf_positive_owner'),('stdu_scan_worker'),
    ('stdu_scan_operator'),('stdu_scan_migration_owner'),('stdu_runtime'),
    ('stdu_m46_processor'),('stdu_m46_verifier')) AS cross_role(r)
    WHERE r<>own_group::text AND pg_has_role(session_user,r,'MEMBER'))
  AND NOT has_function_privilege(session_user,'public.inquiry_scan_claim(bytea,uuid)','EXECUTE')
  AND NOT has_function_privilege(session_user,'public.inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid)','EXECUTE')
  AND NOT has_function_privilege(session_user,'public.inquiry_scan_read_authorized(uuid,integer,bytea)','EXECUTE')
  AND NOT has_function_privilege(session_user,'m46.pin_scan_profile(uuid,integer,bytea,text,bytea,bigint)','EXECUTE')
  AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT
    (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)));
END $$;

CREATE FUNCTION m46.pdf_positive_note_health(p_ready boolean,p_instance text,p_engine text,p_db_version text,
 p_db_date timestamptz,p_fingerprint bytea,p_probe_before_ms bigint,p_probe_after_ms bigint)
RETURNS TABLE(accepted boolean,health_epoch bigint,observed_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE h m46.pdf_positive_health%ROWTYPE; t timestamptz; ms bigint; ok boolean; ep bigint;
BEGIN
 PERFORM m46.pdf_positive_role('monitor');
 SELECT * INTO STRICT h FROM m46.pdf_positive_health WHERE singleton FOR UPDATE;
 t:=clock_timestamp(); ms:=m46.pdf_positive_ms(t);
 -- Replayed or reordered measurement may not refresh the heartbeat.
 IF p_ready IS TRUE AND (p_instance,p_engine,p_db_version,p_db_date,p_fingerprint,p_probe_before_ms,p_probe_after_ms)
  IS NOT DISTINCT FROM (h.instance,h.engine,h.db_version,h.db_date,h.fingerprint,h.probe_before_ms,h.probe_after_ms)
  AND h.ready THEN
  RETURN QUERY SELECT false,h.epoch,h.observed_at; RETURN;
 END IF;
 ok:=coalesce(p_ready AND p_instance COLLATE "C" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9]{1,10}:[0-9]{1,20}$'
  AND p_engine='ClamAV 1.4.7' AND p_db_version COLLATE "C" ~ '^[1-9][0-9]{0,9}$'
  AND p_db_date BETWEEN t-interval '24 hours' AND t AND p_db_date=date_trunc('second',p_db_date)
  AND octet_length(p_fingerprint)=32 AND p_fingerprint=m46.pdf_positive_fingerprint(p_engine,p_db_version,p_db_date)
  AND p_probe_before_ms>=ms-5000 AND p_probe_before_ms<p_probe_after_ms AND p_probe_after_ms<=ms
  AND (h.instance IS DISTINCT FROM p_instance OR h.probe_after_ms IS NULL OR p_probe_after_ms>h.probe_after_ms),false);
 ep:=h.epoch+CASE WHEN (h.ready,h.instance,h.fingerprint) IS DISTINCT FROM
  (ok,CASE WHEN ok THEN p_instance END,CASE WHEN ok THEN p_fingerprint END)
  OR h.observed_at+interval '10 seconds'<=t
  OR (h.ready AND (h.probe_after_ms<ms-5000 OR h.db_date<t-interval '24 hours')) THEN 1 ELSE 0 END;
 UPDATE m46.pdf_positive_health SET ready=ok,epoch=ep,observed_at=t,
  instance=CASE WHEN ok THEN p_instance END,engine=CASE WHEN ok THEN p_engine END,
  db_version=CASE WHEN ok THEN p_db_version END,db_date=CASE WHEN ok THEN p_db_date END,
  fingerprint=CASE WHEN ok THEN p_fingerprint END,probe_before_ms=CASE WHEN ok THEN p_probe_before_ms END,
  probe_after_ms=CASE WHEN ok THEN p_probe_after_ms END WHERE singleton;
 -- Late completion may not publish stale readiness.
 IF ok AND (clock_timestamp()>=t+interval '5 seconds'
            OR m46.pdf_positive_ms(clock_timestamp())-p_probe_after_ms>5000)
 THEN
  UPDATE m46.pdf_positive_health SET ready=false,epoch=epoch+1,observed_at=clock_timestamp(),
   instance=NULL,engine=NULL,db_version=NULL,db_date=NULL,fingerprint=NULL,probe_before_ms=NULL,probe_after_ms=NULL WHERE singleton;
  RETURN QUERY SELECT false,x.epoch,x.observed_at FROM m46.pdf_positive_health x WHERE singleton; RETURN;
 END IF;
 RETURN QUERY SELECT ok,ep,t;
END $$;

CREATE FUNCTION m46.pdf_positive_health_ok(h m46.pdf_positive_health,t timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(h.ready AND h.observed_at<=t AND t<h.observed_at+interval '10 seconds'
  AND h.engine='ClamAV 1.4.7' AND h.db_date BETWEEN t-interval '24 hours' AND t
  AND h.fingerprint=m46.pdf_positive_fingerprint(h.engine,h.db_version,h.db_date)
  AND h.probe_after_ms BETWEEN m46.pdf_positive_ms(t)-5000 AND m46.pdf_positive_ms(t)
  AND h.probe_before_ms<h.probe_after_ms,false)
$$;
CREATE FUNCTION m46.pdf_positive_source_ok(j public.inquiry_source_document_scan_job,
 s public.inquiry_source_document,i public.inquiry_upload_intent) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(j.source_document_id=s.id AND j.source_storage_key=s.storage_key
  AND j.source_sha256=s.sha256 AND j.source_size_bytes=s.size_bytes
  AND s.safety_state IN ('QUARANTINED','SCAN_ERROR') AND s.size_bytes BETWEEN 1 AND 1048576
  AND s.detected_mime_type='application/pdf' AND right(s.original_filename,4)='.pdf'
  AND i.id=s.upload_intent_id AND i.inquiry_id=s.inquiry_id AND i.state='CONSUMED'
  AND i.declared_mime_type='application/pdf' AND i.declared_size_bytes=s.size_bytes
  AND (i.expected_sha256 IS NULL OR i.expected_sha256=s.sha256),false)
$$;

-- Separate targeted PDF claim; generic CSV/negative corpus must remain
-- disjoint. Share the scanner concurrency advisory lock, not its authority.
CREATE FUNCTION m46.pdf_positive_claim(p_document uuid,p_lease_hash bytea,p_request uuid)
RETURNS TABLE(job_id uuid,source_document_id uuid,expected_sha256 bytea,expected_size_bytes bigint,
 profile_limit_bytes bigint,job_version integer,lease_expires_at timestamptz,source_mime text,
 inquiry_id uuid,fixture_id text,corpus_generation bigint,
 health_epoch bigint,scanner_instance text,scanner_fingerprint bytea,claimed_ms bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE j public.inquiry_source_document_scan_job%ROWTYPE; s public.inquiry_source_document%ROWTYPE;
 i public.inquiry_upload_intent%ROWTYPE; c m46.pdf_positive_corpus%ROWTYPE;
 h m46.pdf_positive_health%ROWTYPE; b m46.pdf_positive_claim_binding%ROWTYPE; t timestamptz;
BEGIN
 PERFORM m46.pdf_positive_role('raw');
 PERFORM m46.pdf_positive_must(p_document IS NOT NULL AND p_request IS NOT NULL AND octet_length(p_lease_hash)=32
  AND pg_try_advisory_xact_lock(1398031445,46)
  AND NOT EXISTS(SELECT 1 FROM public.inquiry_source_document_scan_job x WHERE x.status='LEASED' AND x.lease_expires_at>clock_timestamp()));
 SELECT x.* INTO STRICT j FROM public.inquiry_source_document_scan_job x WHERE x.source_document_id=p_document FOR UPDATE;
 SELECT x.* INTO STRICT s FROM public.inquiry_source_document x WHERE x.id=j.source_document_id FOR UPDATE;
 SELECT x.* INTO STRICT i FROM public.inquiry_upload_intent x WHERE x.id=s.upload_intent_id FOR SHARE;
 SELECT x.* INTO STRICT c FROM m46.pdf_positive_corpus x WHERE x.sha=s.sha256 AND x.size_bytes=s.size_bytes FOR SHARE;
 SELECT * INTO STRICT h FROM m46.pdf_positive_health WHERE singleton FOR SHARE;
 t:=clock_timestamp();
 PERFORM m46.pdf_positive_must(m46.pdf_positive_source_ok(j,s,i) AND s.id=p_document AND c.enabled
  AND j.attempt_count<5 AND ((j.status IN ('PENDING','RETRY_WAIT') AND j.available_at<=t)
   OR (j.status='LEASED' AND j.lease_expires_at<=t))
  AND NOT EXISTS(SELECT 1 FROM m46.fixture_corpus x WHERE x.sha=c.sha AND x.size_bytes=c.size_bytes)
  AND m46.pdf_positive_health_ok(h,t));
 UPDATE public.inquiry_source_document_scan_job x SET status='LEASED',attempt_count=x.attempt_count+1,version=x.version+1,
  lease_token_hash=p_lease_hash,lease_expires_at=t+interval '240 seconds',failure_code=NULL,
  engine_version=NULL,signature_database_version=NULL,signature_database_date=NULL,signature_set_fingerprint=NULL,
  completed_job_version=NULL,completed_lease_token_hash=NULL,finalize_fingerprint=NULL,last_scan_duration_ms=NULL,
  completed_at=NULL,last_attempt_at=t,updated_at=t WHERE x.id=j.id RETURNING * INTO j;
 INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
 VALUES(gen_random_uuid(),'OPERATOR','inquiry-pdf-positive-scanner','inquiry.document.scan_job_control_changed',
  'InquirySourceDocumentScanJob',j.id,'SUCCESS','SCAN_ATTEMPT_CLAIMED',p_request,jsonb_build_object('version',j.version));
 INSERT INTO m46.pdf_positive_claim_binding(job_id,job_version,lease_hash,document_id,inquiry_id,fixture_id,sha,size_bytes,
  corpus_generation,health_epoch,scanner_instance,engine,db_version,db_date,fingerprint,claimed_at,lease_expires_at,producer)
 VALUES(j.id,j.version,p_lease_hash,s.id,s.inquiry_id,c.fixture_id,s.sha256,s.size_bytes,c.generation,h.epoch,h.instance,
        h.engine,h.db_version,h.db_date,h.fingerprint,j.last_attempt_at,j.lease_expires_at,session_user) RETURNING * INTO b;
 t:=clock_timestamp();
 PERFORM m46.pdf_positive_must(t<b.claimed_at+interval '180 seconds' AND t<b.lease_expires_at-interval '60 seconds'
                          AND m46.pdf_positive_health_ok(h,t));
 RETURN QUERY SELECT b.job_id,b.document_id,b.sha,b.size_bytes,1048576::bigint,
  b.job_version,b.lease_expires_at,'application/pdf'::text,b.inquiry_id,b.fixture_id,b.corpus_generation,
  b.health_epoch,b.scanner_instance,b.fingerprint,m46.pdf_positive_ms(b.claimed_at);
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_CLAIM_REFUSED' USING ERRCODE='42501';
END $$;

-- Existing claim identity is read without a lock only to determine fixed
-- lock order. Re-read everything under locks, check the clock after waits.
CREATE FUNCTION m46.pdf_positive_current(p_job uuid,p_version integer,p_lease_hash bytea)
RETURNS m46.pdf_positive_claim_binding LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b m46.pdf_positive_claim_binding%ROWTYPE; j public.inquiry_source_document_scan_job%ROWTYPE;
 s public.inquiry_source_document%ROWTYPE; i public.inquiry_upload_intent%ROWTYPE;
 c m46.pdf_positive_corpus%ROWTYPE; h m46.pdf_positive_health%ROWTYPE; t timestamptz;
BEGIN
 SELECT x.* INTO STRICT b FROM m46.pdf_positive_claim_binding x WHERE x.job_id=p_job AND x.job_version=p_version AND x.lease_hash=p_lease_hash;
 SELECT x.* INTO STRICT j FROM public.inquiry_source_document_scan_job x WHERE x.id=p_job FOR UPDATE;
 SELECT x.* INTO STRICT s FROM public.inquiry_source_document x WHERE x.id=b.document_id FOR SHARE;
 SELECT x.* INTO STRICT i FROM public.inquiry_upload_intent x WHERE x.id=s.upload_intent_id FOR SHARE;
 SELECT x.* INTO STRICT c FROM m46.pdf_positive_corpus x WHERE x.fixture_id=b.fixture_id FOR SHARE;
 SELECT * INTO STRICT h FROM m46.pdf_positive_health WHERE singleton FOR SHARE;
 SELECT x.* INTO STRICT b FROM m46.pdf_positive_claim_binding x WHERE x.job_id=p_job AND x.job_version=p_version AND x.lease_hash=p_lease_hash FOR SHARE;
 t:=clock_timestamp();
 PERFORM m46.pdf_positive_must(m46.pdf_positive_source_ok(j,s,i) AND j.status='LEASED' AND j.version=b.job_version
  AND j.lease_token_hash=b.lease_hash AND j.lease_expires_at=b.lease_expires_at AND j.last_attempt_at=b.claimed_at
  AND s.id=b.document_id AND s.inquiry_id=b.inquiry_id AND s.sha256=b.sha AND s.size_bytes=b.size_bytes
  AND t>=b.claimed_at AND t<b.claimed_at+interval '180 seconds' AND t<b.lease_expires_at-interval '60 seconds'
  AND c.enabled AND c.generation=b.corpus_generation
  AND NOT EXISTS(SELECT 1 FROM m46.fixture_corpus x WHERE x.sha=c.sha AND x.size_bytes=c.size_bytes)
  AND c.sha=b.sha AND c.size_bytes=b.size_bytes AND m46.pdf_positive_health_ok(h,t)
  AND h.epoch=b.health_epoch AND h.instance=b.scanner_instance AND h.engine=b.engine
  AND h.db_version=b.db_version AND h.db_date=b.db_date AND h.fingerprint=b.fingerprint);
 RETURN b;
END $$;

-- This is NOT the old scanner stream procedure. Exact one-shot capability
-- may be consumed only by the private runtime listener on the bound positive
-- lease; EOF/digest/trailer are independently verified by the dedicated raw worker.
CREATE FUNCTION m46.pdf_positive_read_authorized(p_job uuid,p_version integer,p_lease_hash bytea)
RETURNS TABLE(source_document_id uuid,source_storage_key text,source_sha256 bytea,source_size_bytes bigint,budget_ms integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE b m46.pdf_positive_claim_binding%ROWTYPE; s public.inquiry_source_document%ROWTYPE; at_time timestamptz; budget int;
BEGIN
 PERFORM m46.pdf_positive_must(session_user='stdu_runtime' AND p_job IS NOT NULL AND p_version>0 AND octet_length(p_lease_hash)=32);
 b:=m46.pdf_positive_current(p_job,p_version,p_lease_hash);
 SELECT x.* INTO STRICT s FROM public.inquiry_source_document x WHERE x.id=b.document_id;
 at_time:=clock_timestamp();
 INSERT INTO m46.pdf_positive_stream_access(job_id,job_version,authorized_at) VALUES(p_job,p_version,at_time);
 b:=m46.pdf_positive_current(p_job,p_version,p_lease_hash);
 budget:=floor(extract(epoch FROM (least(b.claimed_at+interval '180 seconds',b.lease_expires_at-interval '60 seconds')-clock_timestamp()))*1000)::integer;
 PERFORM m46.pdf_positive_must(budget BETWEEN 1 AND 180000);
 RETURN QUERY SELECT s.id,s.storage_key::text,b.sha,b.size_bytes,budget;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_READ_REFUSED' USING ERRCODE='42501';
END $$;

CREATE FUNCTION m46.pdf_positive_snapshot(p_document uuid) RETURNS TABLE(snapshot_text text,snapshot_sha256 bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE b m46.pdf_positive_claim_binding%ROWTYPE; h m46.pdf_positive_health%ROWTYPE; t timestamptz; ms bigint; canon text; hash bytea;
BEGIN
 PERFORM m46.pdf_positive_role('verifier');
 SELECT x.* INTO STRICT b FROM m46.pdf_positive_claim_binding x JOIN public.inquiry_source_document_scan_job j ON j.id=x.job_id
  AND j.version=x.job_version AND j.lease_token_hash=x.lease_hash AND j.status='LEASED' WHERE x.document_id=p_document;
 b:=m46.pdf_positive_current(b.job_id,b.job_version,b.lease_hash);
 SELECT * INTO STRICT h FROM m46.pdf_positive_health WHERE singleton;
 t:=clock_timestamp(); ms:=m46.pdf_positive_ms(t);
 canon:=m46.pdf_positive_canonical(jsonb_build_object('schema','m46-pdf-positive-verifier-lease-input-v1','status','LEASED',
  'fixture_id',b.fixture_id,'profile','PDF-TEXT-1','policy','spec-processing-v1',
  'job_id',b.job_id::text,'job_version',b.job_version,'inquiry_id',b.inquiry_id::text,'document_id',b.document_id::text,
  'lease_hash',encode(b.lease_hash,'hex'),'lease_expires_ms',m46.pdf_positive_ms(b.lease_expires_at),'snapshot_ms',ms,
  'source_sha256',encode(b.sha,'hex'),'source_size',b.size_bytes,'declared_mime','application/pdf','detected_mime','application/pdf','extension','.pdf',
  'corpus_generation',b.corpus_generation,'health_epoch',b.health_epoch,'health_observed_ms',m46.pdf_positive_ms(h.observed_at),
  'scanner_instance',b.scanner_instance,'scanner_engine',b.engine,'scanner_db_version',b.db_version,
  'scanner_db_date',m46.pdf_positive_date(b.db_date),'scanner_fingerprint',encode(b.fingerprint,'hex')));
 hash:=sha256(convert_to(canon,'UTF8'));
 INSERT INTO m46.pdf_positive_challenge(job_id,job_version,snapshot_ms,snapshot_text,snapshot_sha,producer)
 VALUES(b.job_id,b.job_version,ms,canon,hash,session_user);
 b:=m46.pdf_positive_current(b.job_id,b.job_version,b.lease_hash);
 PERFORM m46.pdf_positive_must(m46.pdf_positive_ms(clock_timestamp())-ms<=5000);
 RETURN QUERY SELECT canon,hash;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_SNAPSHOT_REFUSED' USING ERRCODE='42501';
END $$;

CREATE FUNCTION m46.pdf_positive_times(b m46.pdf_positive_claim_binding,start_ms bigint,finish_ms bigint,
 before_ms bigint,after_ms bigint,t timestamptz) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(start_ms>=m46.pdf_positive_ms(b.claimed_at)
  AND finish_ms>=start_ms AND finish_ms-start_ms<=180000 AND before_ms>=start_ms
  AND before_ms<after_ms AND after_ms<=finish_ms AND finish_ms<=m46.pdf_positive_ms(t)
  AND m46.pdf_positive_ms(t)-after_ms<=5000 AND m46.pdf_positive_ms(b.lease_expires_at)-finish_ms>60000,false)
$$;
CREATE FUNCTION m46.pdf_positive_attestation(a jsonb,b m46.pdf_positive_claim_binding,start_ms bigint,finish_ms bigint) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF m46.pdf_positive_keys(a,ARRAY['engine','db_version','db_date','fingerprint','age_seconds','ready']) IS DISTINCT FROM true THEN RETURN false; END IF;
 RETURN coalesce((a-'age_seconds')=jsonb_build_object('engine',b.engine,'db_version',b.db_version,
  'db_date',m46.pdf_positive_date(b.db_date),'fingerprint',encode(b.fingerprint,'hex'),'ready',true)
  AND jsonb_typeof(a->'age_seconds')='number' AND (a->>'age_seconds')::bigint BETWEEN 0 AND 86400
  AND (a->>'age_seconds')::bigint BETWEEN floor((start_ms-m46.pdf_positive_ms(b.db_date))/1000.0)
       AND floor((finish_ms-m46.pdf_positive_ms(b.db_date))/1000.0),false);
END $$;

CREATE FUNCTION m46.pdf_positive_record_raw(p_observation text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE v jsonb; b m46.pdf_positive_claim_binding%ROWTYPE; t timestamptz;
 start_ms bigint; finish_ms bigint; before_ms bigint; after_ms bigint; duration_ms bigint; hash bytea;
BEGIN
 PERFORM m46.pdf_positive_role('raw');
 v:=m46.pdf_positive_parse(p_observation,16384);
 PERFORM m46.pdf_positive_must(m46.pdf_positive_keys(v,ARRAY['schema','authority','profile','policy','fixture_id','job_id','job_version',
  'inquiry_id','document_id','lease_hash','lease_expires_ms','source_sha256','source_size','corpus_generation',
  'health_epoch','complete_trailer','raw_reply','started_ms','finished_ms','duration_ms','scanner_instance','probe_before_ms',
  'probe_after_ms','start','end','body_sha256']));
 b:=m46.pdf_positive_current((v->>'job_id')::uuid,(v->>'job_version')::integer,decode(v->>'lease_hash','hex'));
 PERFORM m46.pdf_positive_must((v-ARRAY['started_ms','finished_ms','duration_ms','probe_before_ms','probe_after_ms','start','end','body_sha256'])=
  jsonb_build_object('schema','m46-pdf-positive-raw-observation-v1','authority','NONE','profile','PDF-TEXT-1','policy','spec-processing-v1',
   'fixture_id',b.fixture_id,'job_id',b.job_id::text,'job_version',b.job_version,'inquiry_id',b.inquiry_id::text,'document_id',b.document_id::text,
   'lease_hash',encode(b.lease_hash,'hex'),'lease_expires_ms',m46.pdf_positive_ms(b.lease_expires_at),
   'source_sha256',encode(b.sha,'hex'),'source_size',b.size_bytes,
   'corpus_generation',b.corpus_generation,'health_epoch',b.health_epoch,'complete_trailer',true,'raw_reply','NO_DETECTION','scanner_instance',b.scanner_instance)
  AND (SELECT bool_and(jsonb_typeof(v->k)='number') FROM unnest(ARRAY['started_ms','finished_ms','duration_ms','probe_before_ms','probe_after_ms']) AS x(k)));
 start_ms:=(v->>'started_ms')::bigint; finish_ms:=(v->>'finished_ms')::bigint;
 before_ms:=(v->>'probe_before_ms')::bigint; after_ms:=(v->>'probe_after_ms')::bigint; duration_ms:=(v->>'duration_ms')::bigint;
 t:=clock_timestamp();
 hash:=sha256(convert_to(m46.pdf_positive_canonical(v-'body_sha256'),'UTF8'));
 PERFORM m46.pdf_positive_must(v->'body_sha256'=to_jsonb(encode(hash,'hex')) AND m46.pdf_positive_times(b,start_ms,finish_ms,before_ms,after_ms,t)
  AND EXISTS(SELECT 1 FROM m46.pdf_positive_stream_access x WHERE x.job_id=b.job_id AND x.job_version=b.job_version
    AND m46.pdf_positive_ms(x.authorized_at) BETWEEN start_ms AND finish_ms)
  AND duration_ms BETWEEN 0 AND 180000 AND abs(finish_ms-start_ms-duration_ms)<=1000
  AND m46.pdf_positive_attestation(v->'start',b,start_ms,finish_ms) AND m46.pdf_positive_attestation(v->'end',b,start_ms,finish_ms)
  AND (v->'start'->>'age_seconds')::bigint<=(v->'end'->>'age_seconds')::bigint);
 INSERT INTO m46.pdf_positive_raw_evidence(job_id,job_version,observation,body_sha,probe_after_ms,producer)
 VALUES(b.job_id,b.job_version,v,hash,after_ms,session_user);
 b:=m46.pdf_positive_current(b.job_id,b.job_version,b.lease_hash);
 PERFORM m46.pdf_positive_must(m46.pdf_positive_times(b,start_ms,finish_ms,before_ms,after_ms,clock_timestamp()));
 RETURN true;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_RAW_REFUSED' USING ERRCODE='42501';
END $$;

CREATE FUNCTION m46.pdf_positive_record_verifier(p_candidate_text text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE v jsonb; snap jsonb; observed jsonb; stream_list jsonb; manifest jsonb; b m46.pdf_positive_claim_binding%ROWTYPE;
 ch m46.pdf_positive_challenge%ROWTYPE; c m46.pdf_positive_corpus%ROWTYPE; t timestamptz;
 start_ms bigint; finish_ms bigint; before_ms bigint; after_ms bigint; hash bytea; mh bytea;
BEGIN
 PERFORM m46.pdf_positive_role('verifier');
 v:=m46.pdf_positive_parse(p_candidate_text,32768);
 PERFORM m46.pdf_positive_must(m46.pdf_positive_keys(v,ARRAY['schema','authority','requires_db_reread','lease_snapshot','observed_environment',
  'manifest','manifest_sha256','scanner','started_ms','finished_ms','body_sha256'])
  AND v->'schema'='"m46-pdf-positive-observation-candidate-v1"'::jsonb AND v->'authority'='"NONE"'::jsonb
  AND v->'requires_db_reread'='true'::jsonb AND v->'observed_environment'='"ISOLATED_SIDECAR"'::jsonb
  AND jsonb_typeof(v->'started_ms')='number' AND jsonb_typeof(v->'finished_ms')='number');
 snap:=v->'lease_snapshot'; observed:=v->'scanner';
 b:=m46.pdf_positive_current((snap->>'job_id')::uuid,(snap->>'job_version')::integer,decode(snap->>'lease_hash','hex'));
 SELECT x.* INTO STRICT ch FROM m46.pdf_positive_challenge x WHERE x.job_id=b.job_id AND x.job_version=b.job_version FOR SHARE;
 SELECT x.* INTO STRICT c FROM m46.pdf_positive_corpus x WHERE x.fixture_id=b.fixture_id;
 PERFORM m46.pdf_positive_must(ch.producer=session_user
  AND ch.snapshot_text=m46.pdf_positive_canonical(snap) AND ch.snapshot_sha=sha256(convert_to(ch.snapshot_text,'UTF8'))
  AND m46.pdf_positive_keys(observed,ARRAY['instance','engine','db_version','db_date','fingerprint','probe_before_ms','probe_after_ms'])
  AND (observed-ARRAY['probe_before_ms','probe_after_ms'])=jsonb_build_object(
   'instance',b.scanner_instance,'engine',b.engine,'db_version',b.db_version,'db_date',m46.pdf_positive_date(b.db_date),'fingerprint',encode(b.fingerprint,'hex'))
  AND jsonb_typeof(observed->'probe_before_ms')='number' AND jsonb_typeof(observed->'probe_after_ms')='number');
 SELECT jsonb_agg(jsonb_build_object('object_id',object_id,'page',page,'raw_offset',raw_offset,
  'raw_size',raw_size,'raw_sha256',encode(raw_sha,'hex'),'decoded_size',decoded_size,'decoded_sha256',encode(decoded_sha,'hex'),
  'scanner_reply','NO_DETECTION') ORDER BY ordinal) INTO stream_list FROM m46.pdf_positive_expected_stream WHERE fixture_id=b.fixture_id;
 PERFORM m46.pdf_positive_must(jsonb_array_length(stream_list)=c.streams);
 manifest:=jsonb_build_object('profile','PDF-TEXT-1','original_sha256',encode(b.sha,'hex'),'original_size',b.size_bytes,
  'pages',c.pages,'original_reply','NO_DETECTION','streams',stream_list);
 mh:=sha256(convert_to(m46.pdf_positive_canonical(manifest),'UTF8'));
 hash:=sha256(convert_to(m46.pdf_positive_canonical(v-'body_sha256'),'UTF8'));
 start_ms:=(v->>'started_ms')::bigint; finish_ms:=(v->>'finished_ms')::bigint;
 before_ms:=(observed->>'probe_before_ms')::bigint; after_ms:=(observed->>'probe_after_ms')::bigint;
 t:=clock_timestamp();
 PERFORM m46.pdf_positive_must(v->'manifest'=manifest AND v->'manifest_sha256'=to_jsonb(encode(mh,'hex'))
  AND v->'body_sha256'=to_jsonb(encode(hash,'hex')) AND start_ms BETWEEN ch.snapshot_ms AND ch.snapshot_ms+5000
  AND start_ms-(snap->>'health_observed_ms')::bigint BETWEEN 0 AND 10000
  AND start_ms-m46.pdf_positive_ms(b.db_date) BETWEEN 0 AND 86400000
  AND m46.pdf_positive_times(b,start_ms,finish_ms,before_ms,after_ms,t));
 INSERT INTO m46.pdf_positive_verifier_evidence(job_id,job_version,candidate,body_sha,manifest_sha,probe_after_ms,producer)
 VALUES(b.job_id,b.job_version,v,hash,mh,after_ms,session_user);
 b:=m46.pdf_positive_current(b.job_id,b.job_version,b.lease_hash);
 PERFORM m46.pdf_positive_must(m46.pdf_positive_times(b,start_ms,finish_ms,before_ms,after_ms,clock_timestamp()));
 RETURN true;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_VERIFIER_REFUSED' USING ERRCODE='42501';
END $$;

-- Shared closed recomputation for persisted qualification; no caller authority.
CREATE FUNCTION m46.pdf_positive_finalize_digest(b m46.pdf_positive_claim_binding,r m46.pdf_positive_raw_evidence,
 v m46.pdf_positive_verifier_evidence,t timestamptz) RETURNS bytea
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT sha256(convert_to(m46.pdf_positive_canonical(jsonb_build_object(
  'schema','m46-pdf-positive-finalize-v1','profile','PDF-TEXT-1','policy','spec-processing-v1',
  'job_id',b.job_id::text,'document_id',b.document_id::text,'inquiry_id',b.inquiry_id::text,'fixture_id',b.fixture_id,
  'job_version',b.job_version,'lease_hash',encode(b.lease_hash,'hex'),'source_sha256',encode(b.sha,'hex'),'source_size',b.size_bytes,
  'raw_body_sha256',encode(r.body_sha,'hex'),'verifier_body_sha256',encode(v.body_sha,'hex'),'manifest_sha256',encode(v.manifest_sha,'hex'),
  'corpus_generation',b.corpus_generation,'health_epoch',b.health_epoch,'scanner_instance',b.scanner_instance,
  'scanner_fingerprint',encode(b.fingerprint,'hex'),'closed_at_ms',m46.pdf_positive_ms(t),'result','CLEAN')),'UTF8'))
$$;
CREATE FUNCTION m46.pdf_positive_receipt_body(b m46.pdf_positive_claim_binding,r m46.pdf_positive_raw_evidence,
 v m46.pdf_positive_verifier_evidence,t timestamptz) RETURNS jsonb
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('schema','m46-pdf-db-positive-receipt-v1','authority','SEALED_PDF_SCAN_ONLY','profile','PDF-TEXT-1','policy','spec-processing-v1',
  'job_id',b.job_id::text,'document_id',b.document_id::text,'inquiry_id',b.inquiry_id::text,'fixture_id',b.fixture_id,
  'source_sha256',encode(b.sha,'hex'),'source_size',b.size_bytes,'raw_body_sha256',encode(r.body_sha,'hex'),
  'verifier_body_sha256',encode(v.body_sha,'hex'),'manifest_sha256',encode(v.manifest_sha,'hex'),
  'corpus_generation',b.corpus_generation,'health_epoch',b.health_epoch,
  'scanner_instance',b.scanner_instance,'scanner_fingerprint',encode(b.fingerprint,'hex'),
  'completed_job_version',b.job_version,'current_job_version',b.job_version+1,
  'job_status','COMPLETE','source_state','CLEAN','closed_at_ms',m46.pdf_positive_ms(t))
$$;

-- A distinct positive scan receipt, never a processing grant. Both observed
-- candidates are inert until this fixed definer commits all three durable facts.
CREATE FUNCTION m46.pdf_positive_close(p_job uuid,p_version integer,p_lease_hash bytea,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1500ms' AS $$
DECLARE b m46.pdf_positive_claim_binding%ROWTYPE; r m46.pdf_positive_raw_evidence%ROWTYPE;
 v m46.pdf_positive_verifier_evidence%ROWTYPE; h m46.pdf_positive_health%ROWTYPE;
 j public.inquiry_source_document_scan_job%ROWTYPE; s public.inquiry_source_document%ROWTYPE;
 i public.inquiry_upload_intent%ROWTYPE; c m46.pdf_positive_corpus%ROWTYPE;
 t timestamptz; duration integer; fp bytea; body jsonb; result jsonb; receipt_hash bytea;
BEGIN
 PERFORM m46.pdf_positive_role('raw');
 PERFORM m46.pdf_positive_must(p_request IS NOT NULL);
 b:=m46.pdf_positive_current(p_job,p_version,p_lease_hash);
 SELECT x.* INTO STRICT r FROM m46.pdf_positive_raw_evidence x WHERE x.job_id=p_job AND x.job_version=p_version FOR SHARE;
 SELECT x.* INTO STRICT v FROM m46.pdf_positive_verifier_evidence x WHERE x.job_id=p_job AND x.job_version=p_version FOR SHARE;
 SELECT * INTO STRICT h FROM m46.pdf_positive_health WHERE singleton;
 SELECT x.* INTO STRICT s FROM public.inquiry_source_document x WHERE x.id=b.document_id;
 t:=clock_timestamp();
 PERFORM m46.pdf_positive_must(r.producer='stdu_m46_pdf_pos_scan_test' AND v.producer='stdu_m46_pdf_pos_verifier_test'
  AND r.producer<>v.producer AND h.probe_before_ms>greatest((r.observation->>'finished_ms')::bigint,(v.candidate->>'finished_ms')::bigint)
  AND m46.pdf_positive_health_ok(h,t) AND t<b.claimed_at+interval '180 seconds' AND t<b.lease_expires_at-interval '60 seconds');
 duration:=floor(extract(epoch FROM (t-b.claimed_at))*1000)::integer;
 PERFORM m46.pdf_positive_must(duration BETWEEN 0 AND 180000);
 -- Exact positive profile-specific fingerprint binds both observations,
 -- immutable source, claim, monitor epoch and completion time, not CSV proof.
 fp:=m46.pdf_positive_finalize_digest(b,r,v,t);
 UPDATE public.inquiry_source_document SET safety_state='CLEAN' WHERE id=b.document_id;
 INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
 VALUES(gen_random_uuid(),'OPERATOR','inquiry-pdf-positive-scanner','inquiry.document.scan_state_changed',
  'InquirySourceDocument',b.document_id,'SUCCESS','SCAN_CLEAN',p_request,
  jsonb_build_object('previousState',s.safety_state,'state','CLEAN','version',b.job_version+1));
 UPDATE public.inquiry_source_document_scan_job x SET status='COMPLETE',version=x.version+1,
  lease_token_hash=NULL,lease_expires_at=NULL,failure_code=NULL,
  engine_version=b.engine,signature_database_version=b.db_version,signature_database_date=b.db_date,signature_set_fingerprint=b.fingerprint,
  completed_job_version=b.job_version,completed_lease_token_hash=b.lease_hash,finalize_fingerprint=fp,
  last_scan_duration_ms=duration,completed_at=t,updated_at=t WHERE x.id=b.job_id;
 body:=m46.pdf_positive_receipt_body(b,r,v,t);
 receipt_hash:=sha256(convert_to(m46.pdf_positive_canonical(body),'UTF8'));
 result:=body||jsonb_build_object('receipt_sha256',encode(receipt_hash,'hex'));
 INSERT INTO m46.pdf_positive_receipt(job_id,job_version,receipt,receipt_sha,closed_at)
 VALUES(p_job,p_version,result,receipt_hash,t);
 -- Recheck after all writes/index/audit waits, without re-opening the cleared lease.
 SELECT x.* INTO STRICT j FROM public.inquiry_source_document_scan_job x WHERE x.id=p_job;
 SELECT x.* INTO STRICT s FROM public.inquiry_source_document x WHERE x.id=b.document_id;
 SELECT x.* INTO STRICT i FROM public.inquiry_upload_intent x WHERE x.id=s.upload_intent_id;
 SELECT x.* INTO STRICT c FROM m46.pdf_positive_corpus x WHERE x.fixture_id=b.fixture_id;
 SELECT * INTO STRICT h FROM m46.pdf_positive_health WHERE singleton;
 t:=clock_timestamp();
 PERFORM m46.pdf_positive_must(t<b.claimed_at+interval '180 seconds' AND t<b.lease_expires_at-interval '60 seconds'
  AND j.status='COMPLETE' AND j.failure_code IS NULL AND j.version=p_version+1
  AND j.completed_job_version=p_version AND j.completed_lease_token_hash=p_lease_hash AND j.finalize_fingerprint=fp
  AND j.lease_token_hash IS NULL AND j.lease_expires_at IS NULL AND s.safety_state='CLEAN'
  AND j.completed_at IS NOT NULL AND j.completed_at<=t AND j.engine_version=b.engine AND j.signature_set_fingerprint=b.fingerprint
  AND j.signature_database_version=b.db_version AND j.signature_database_date=b.db_date
  AND j.source_document_id=s.id AND j.source_storage_key=s.storage_key AND s.inquiry_id=b.inquiry_id
  AND j.source_sha256=b.sha AND s.sha256=b.sha AND j.source_size_bytes=b.size_bytes AND s.size_bytes=b.size_bytes
  AND s.detected_mime_type='application/pdf' AND right(s.original_filename,4)='.pdf'
  AND i.id=s.upload_intent_id AND i.inquiry_id=s.inquiry_id AND i.state='CONSUMED'
  AND i.declared_mime_type='application/pdf' AND i.declared_size_bytes=s.size_bytes
  AND (i.expected_sha256 IS NULL OR i.expected_sha256=s.sha256)
  AND c.enabled AND c.generation=b.corpus_generation AND c.sha=b.sha AND c.size_bytes=b.size_bytes
  AND NOT EXISTS(SELECT 1 FROM m46.fixture_corpus x WHERE x.sha=c.sha AND x.size_bytes=c.size_bytes)
  AND m46.pdf_positive_health_ok(h,t) AND h.epoch=b.health_epoch AND h.instance=b.scanner_instance
  AND h.engine=b.engine AND h.db_version=b.db_version AND h.db_date=b.db_date AND h.fingerprint=b.fingerprint
  AND h.probe_before_ms>greatest((r.observation->>'finished_ms')::bigint,(v.candidate->>'finished_ms')::bigint));
 RETURN result;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_CLOSE_REFUSED' USING ERRCODE='42501';
END $$;

-- Distinct owner-only current qualification; no API grant here. Historical
-- receipt persists, but loss of monitor, instance/epoch or corpus generation
-- immediately removes qualification without changing the historical scan.
CREATE VIEW m46.pdf_positive_qualified_source AS
SELECT s.id AS document_id,s.inquiry_id,j.id AS job_id,b.job_version,b.lease_hash,b.sha,b.size_bytes,s.storage_key,
 s.detected_mime_type AS mime,'PDF-TEXT-1'::text AS profile,'spec-processing-v1'::text AS policy,
 b.corpus_generation,b.health_epoch,b.scanner_instance,j.finalize_fingerprint AS scan_fingerprint,
 b.db_date+interval '24 hours' AS scanner_deadline,
 least(h.observed_at+interval '10 seconds',to_timestamp((h.probe_after_ms+5000)/1000.0)) AS health_deadline,
 q.receipt_sha,b.fixture_id
FROM m46.pdf_positive_claim_binding b
JOIN m46.pdf_positive_receipt q USING(job_id,job_version)
JOIN m46.pdf_positive_raw_evidence r USING(job_id,job_version)
JOIN m46.pdf_positive_verifier_evidence v USING(job_id,job_version)
JOIN m46.pdf_positive_corpus c ON c.fixture_id=b.fixture_id AND c.sha=b.sha AND c.size_bytes=b.size_bytes
 AND c.enabled AND c.generation=b.corpus_generation
JOIN m46.pdf_positive_health h ON h.singleton AND h.epoch=b.health_epoch AND h.instance=b.scanner_instance
 AND h.engine=b.engine AND h.db_version=b.db_version AND h.db_date=b.db_date AND h.fingerprint=b.fingerprint
JOIN public.inquiry_source_document_scan_job j ON j.id=b.job_id AND j.source_document_id=b.document_id
 AND j.completed_job_version=b.job_version AND j.version=b.job_version+1 AND j.completed_lease_token_hash=b.lease_hash
 AND j.source_sha256=b.sha AND j.source_size_bytes=b.size_bytes
JOIN public.inquiry_source_document s ON s.id=b.document_id AND s.inquiry_id=b.inquiry_id AND s.sha256=b.sha AND s.size_bytes=b.size_bytes
 AND s.storage_key=j.source_storage_key
JOIN public.inquiry_upload_intent i ON i.id=s.upload_intent_id AND i.inquiry_id=s.inquiry_id
WHERE s.safety_state='CLEAN' AND s.detected_mime_type='application/pdf' AND right(s.original_filename,4)='.pdf'
 AND i.state='CONSUMED' AND i.declared_mime_type='application/pdf' AND i.declared_size_bytes=s.size_bytes
 AND (i.expected_sha256 IS NULL OR i.expected_sha256=s.sha256)
 AND j.status='COMPLETE' AND j.failure_code IS NULL AND j.lease_token_hash IS NULL AND j.lease_expires_at IS NULL
 AND j.engine_version=b.engine AND j.signature_database_version=b.db_version AND j.signature_database_date=b.db_date
 AND j.signature_set_fingerprint=b.fingerprint
 AND j.finalize_fingerprint=m46.pdf_positive_finalize_digest(b,r,v,q.closed_at)
 AND j.completed_at=q.closed_at AND j.completed_at<=clock_timestamp()
 AND q.receipt=m46.pdf_positive_receipt_body(b,r,v,q.closed_at)||jsonb_build_object('receipt_sha256',encode(q.receipt_sha,'hex'))
 AND q.receipt_sha=sha256(convert_to(m46.pdf_positive_canonical(q.receipt-'receipt_sha256'),'UTF8'))
 AND q.receipt->>'receipt_sha256'=encode(q.receipt_sha,'hex')
 AND q.receipt->>'raw_body_sha256'=encode(r.body_sha,'hex') AND q.receipt->>'verifier_body_sha256'=encode(v.body_sha,'hex')
 AND q.receipt->>'manifest_sha256'=encode(v.manifest_sha,'hex')
 AND h.probe_before_ms>greatest((r.observation->>'finished_ms')::bigint,(v.candidate->>'finished_ms')::bigint)
 AND m46.pdf_positive_health_ok(h,clock_timestamp())
 AND NOT EXISTS(SELECT 1 FROM m46.fixture_corpus x WHERE x.sha=c.sha AND x.size_bytes=c.size_bytes);
ALTER VIEW m46.pdf_positive_qualified_source OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON m46.pdf_positive_qualified_source FROM PUBLIC;

-- Keep positive sealed identities out of the legacy corpus altogether, and
-- restrict mutations of their old scan job to the dedicated definer. INSERT
-- of the initial PENDING row remains the existing guest upload trigger.
CREATE FUNCTION m46.pdf_positive_legacy_corpus_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (NEW.sha,NEW.size_bytes) IN ((decode('93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1','hex'),967),
 (decode('4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50','hex'),8351))
 THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_LEGACY_CORPUS_DENIED' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION m46.pdf_positive_legacy_corpus_guard() OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_legacy_corpus_guard() FROM PUBLIC;
CREATE TRIGGER pdf_positive_disjoint_legacy_corpus BEFORE INSERT OR UPDATE ON m46.fixture_corpus
 FOR EACH ROW EXECUTE FUNCTION m46.pdf_positive_legacy_corpus_guard();
CREATE FUNCTION m46.pdf_positive_job_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (OLD.source_sha256,OLD.source_size_bytes) IN ((decode('93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1','hex'),967),
 (decode('4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50','hex'),8351))
 AND current_user NOT IN ('stdu_m46_pdf_positive_owner','postgres')
 THEN RAISE EXCEPTION 'M46_PDF_POSITIVE_GENERIC_JOB_DENIED' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION m46.pdf_positive_job_guard() OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_job_guard() FROM PUBLIC;
CREATE TRIGGER pdf_positive_disjoint_job BEFORE UPDATE ON public.inquiry_source_document_scan_job
 FOR EACH ROW EXECUTE FUNCTION m46.pdf_positive_job_guard();

-- Exact signatures only; never alter or revoke existing shared functions.
ALTER FUNCTION m46.pdf_positive_rotate_corpus() OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_rotate_corpus() FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_must(boolean) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_must(boolean) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_ms(timestamptz) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_ms(timestamptz) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_date(timestamptz) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_date(timestamptz) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_fingerprint(text,text,timestamptz) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_fingerprint(text,text,timestamptz) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_canonical(jsonb,integer) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_canonical(jsonb,integer) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_parse(text,integer) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_parse(text,integer) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_keys(jsonb,text[]) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_keys(jsonb,text[]) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_role(text) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_role(text) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_note_health(boolean,text,text,text,timestamptz,bytea,bigint,bigint) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_note_health(boolean,text,text,text,timestamptz,bytea,bigint,bigint) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_health_ok(m46.pdf_positive_health,timestamptz) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_health_ok(m46.pdf_positive_health,timestamptz) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_source_ok(public.inquiry_source_document_scan_job,public.inquiry_source_document,public.inquiry_upload_intent) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_source_ok(public.inquiry_source_document_scan_job,public.inquiry_source_document,public.inquiry_upload_intent) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_claim(uuid,bytea,uuid) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_claim(uuid,bytea,uuid) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_current(uuid,integer,bytea) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_current(uuid,integer,bytea) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_snapshot(uuid) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_snapshot(uuid) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_times(m46.pdf_positive_claim_binding,bigint,bigint,bigint,bigint,timestamptz) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_times(m46.pdf_positive_claim_binding,bigint,bigint,bigint,bigint,timestamptz) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_attestation(jsonb,m46.pdf_positive_claim_binding,bigint,bigint) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_attestation(jsonb,m46.pdf_positive_claim_binding,bigint,bigint) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_record_raw(text) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_record_raw(text) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_record_verifier(text) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_record_verifier(text) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_finalize_digest(m46.pdf_positive_claim_binding,m46.pdf_positive_raw_evidence,m46.pdf_positive_verifier_evidence,timestamptz) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_finalize_digest(m46.pdf_positive_claim_binding,m46.pdf_positive_raw_evidence,m46.pdf_positive_verifier_evidence,timestamptz) FROM PUBLIC;
ALTER FUNCTION m46.pdf_positive_receipt_body(m46.pdf_positive_claim_binding,m46.pdf_positive_raw_evidence,m46.pdf_positive_verifier_evidence,timestamptz) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_receipt_body(m46.pdf_positive_claim_binding,m46.pdf_positive_raw_evidence,m46.pdf_positive_verifier_evidence,timestamptz) FROM PUBLIC;
ALTER FUNCTION m46.pdf_positive_close(uuid,integer,bytea,uuid) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_close(uuid,integer,bytea,uuid) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
ALTER FUNCTION m46.pdf_positive_read_authorized(uuid,integer,bytea) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_positive_read_authorized(uuid,integer,bytea) FROM PUBLIC,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor;
GRANT EXECUTE ON FUNCTION m46.pdf_positive_read_authorized(uuid,integer,bytea) TO stdu_runtime;
GRANT EXECUTE ON FUNCTION m46.pdf_positive_claim(uuid,bytea,uuid),m46.pdf_positive_record_raw(text),
 m46.pdf_positive_close(uuid,integer,bytea,uuid) TO stdu_m46_pdf_positive_raw;
GRANT EXECUTE ON FUNCTION m46.pdf_positive_snapshot(uuid),m46.pdf_positive_record_verifier(text) TO stdu_m46_pdf_positive_verifier;
GRANT EXECUTE ON FUNCTION m46.pdf_positive_note_health(boolean,text,text,text,timestamptz,bytea,bigint,bigint) TO stdu_m46_pdf_positive_monitor;
COMMIT;
