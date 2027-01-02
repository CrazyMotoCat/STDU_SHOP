-- A02-L actual 05: exact synthetic §§6.1–7.2 sales arithmetic.
-- Direct, owner-only isolated upgrade on genuine 04, never ordinary deploy.
DO $guard$
DECLARE r jsonb:=current_setting('m5dev.a02_l_install',true)::jsonb;
BEGIN
 IF current_user<>'postgres' OR session_user<>'postgres' OR current_database()<>'stdu_m5_a01_test' OR current_setting('server_version_num')::integer<>180006 OR pg_is_in_recovery()
 OR NOT COALESCE(r->>'profile'='a02-l-v1' AND r->>'preimage'='bd55ed2c7c027726554938c6184e0d025b8b19277fdec86a8a208281303bffc5' AND r->>'lDigest' ~ '^[0-9a-f]{64}$',false)
 OR to_regclass('m5dev.a02_l_marker') IS NOT NULL OR to_regclass('m5dev.structure_marker') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid() AND backend_type='client backend')
 OR NOT EXISTS(SELECT 1 FROM m5dev.instance_marker m JOIN m5dev.a02_marker p ON p.singleton JOIN m5dev.a02_c_marker c ON c.singleton
   WHERE m.singleton AND p.profile='a02-v1' AND c.profile='a02-c-v1' AND p.parent_digest=m.marker_digest AND c.parent_digest=p.a02_digest
   AND m.marker_digest=r->>'parentDigest' AND p.a02_digest=r->>'a02Digest' AND c.c_digest=r->>'cDigest'
   AND m.run_id::text=r->>'runId' AND p.run_id=m.run_id AND c.run_id=m.run_id
   AND m.system_identifier=(SELECT system_identifier::text FROM pg_control_system()) AND m.system_identifier=r->>'systemIdentifier' AND p.system_identifier=m.system_identifier AND c.system_identifier=m.system_identifier
   AND m.database_oid=(SELECT oid::text FROM pg_database WHERE datname=current_database() AND pg_get_userbyid(datdba)='postgres') AND m.database_oid=r->>'databaseOid' AND p.database_oid=m.database_oid AND c.database_oid=m.database_oid
   AND m.database_name=current_database() AND m.database_name=r->>'databaseName' AND p.database_name=m.database_name AND c.database_name=m.database_name
   AND m.owner_role='postgres' AND m.runtime_role='stdu_runtime' AND m.fixture_role='m5dev_fixture'
   AND m.server_host=host(inet_server_addr()) AND m.server_host='127.0.0.1' AND m.server_host=r->>'host' AND p.server_host=m.server_host AND c.server_host=m.server_host
   AND m.server_port=inet_server_port() AND m.server_port::text=r->>'port' AND p.server_port=m.server_port AND c.server_port=m.server_port
   AND m.postmaster_started_at=to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AND m.postmaster_started_at=r->>'postmasterStartedAt' AND p.postmaster_started_at=m.postmaster_started_at AND c.postmaster_started_at=m.postmaster_started_at)
 THEN RAISE EXCEPTION 'A02_L_OWNER_MARKER_MISMATCH'; END IF;
END $guard$;
CREATE TABLE m5dev.a02_l_marker(singleton boolean PRIMARY KEY CHECK(singleton),profile text NOT NULL CHECK(profile='a02-l-v1'),parent_digest text NOT NULL CHECK(m5dev.digest_text(parent_digest)),l_digest text NOT NULL CHECK(m5dev.digest_text(l_digest)),run_id uuid NOT NULL,system_identifier text NOT NULL,database_oid text NOT NULL,database_name text NOT NULL CHECK(database_name='stdu_m5_a01_test'),server_host text NOT NULL CHECK(server_host='127.0.0.1'),server_port integer NOT NULL CHECK(server_port BETWEEN 1025 AND 65535),postmaster_started_at text NOT NULL,CHECK(parent_digest<>l_digest));
INSERT INTO m5dev.a02_l_marker SELECT true,'a02-l-v1',c_digest,current_setting('m5dev.a02_l_install')::jsonb->>'lDigest',run_id,system_identifier,database_oid,database_name,server_host,server_port,postmaster_started_at FROM m5dev.a02_c_marker WHERE singleton;
CREATE TRIGGER l_marker_immutable BEFORE UPDATE OR DELETE ON m5dev.a02_l_marker FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation();
CREATE TRIGGER l_marker_no_truncate BEFORE TRUNCATE ON m5dev.a02_l_marker FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation();
REVOKE ALL ON m5dev.a02_l_marker FROM PUBLIC,stdu_runtime,m5dev_fixture;
GRANT SELECT ON m5dev.a02_l_marker TO stdu_runtime,m5dev_fixture;
REVOKE ALL ON m5dev.instance_marker,m5dev.a02_marker,m5dev.a02_c_marker FROM PUBLIC,stdu_runtime,m5dev_fixture;
ALTER TABLE m5dev.draft_version ADD COLUMN sales_profile text NULL CHECK(sales_profile='A02_L_V1');
ALTER TABLE m5dev.calculation_version ADD COLUMN sales_profile text NULL CHECK(sales_profile='A02_L_V1');
CREATE FUNCTION m5dev.l_require_profile() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN IF NEW.sales_profile IS DISTINCT FROM 'A02_L_V1' OR NEW.composition_profile IS DISTINCT FROM 'A02_C_V1' THEN RAISE EXCEPTION 'A02_L_LEGACY_WRITE_DENIED';END IF;RETURN NEW;END $$;
CREATE TRIGGER l_profile_required BEFORE INSERT ON m5dev.draft_version FOR EACH ROW EXECUTE FUNCTION m5dev.l_require_profile();
CREATE TRIGGER l_profile_required BEFORE INSERT ON m5dev.calculation_version FOR EACH ROW EXECUTE FUNCTION m5dev.l_require_profile();

-- These helpers independently corroborate the reviewed pure input/result, not
-- actual tax eligibility, an A03 margin threshold, quote or production.
CREATE FUNCTION m5dev.l_op(a jsonb,b jsonb,op text) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE an numeric:=(a->>'numerator')::numeric;ad numeric:=(a->>'denominator')::numeric;bn numeric:=(b->>'numerator')::numeric;bd numeric:=(b->>'denominator')::numeric;
BEGIN
 IF NOT COALESCE(m5dev.a02_pair(a,true) AND m5dev.a02_pair(b,true),false) THEN RAISE EXCEPTION 'A02_L_ARITHMETIC_INVARIANT';END IF;
 IF op='+' THEN RETURN m5dev.c_pair(an*bd+bn*ad,ad*bd);
 ELSIF op='-' THEN RETURN m5dev.c_pair(an*bd-bn*ad,ad*bd);
 ELSIF op='*' THEN RETURN m5dev.c_pair(an*bn,ad*bd);
 ELSIF op='/' THEN RETURN m5dev.c_pair(an*bd,ad*bn);
 ELSE RAISE EXCEPTION 'A02_L_ARITHMETIC_INVARIANT';END IF;
END $$;
CREATE FUNCTION m5dev.l_side(t jsonb) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE t->>'kind' WHEN 'TAX_ADDED' THEN 'BASE' WHEN 'TAX_INCLUDED' THEN 'TOTAL' WHEN 'EXPLICIT_NOT_CHARGED' THEN 'BASE_AND_TOTAL' ELSE NULL END
$$;
CREATE FUNCTION m5dev.l_nearest(a jsonb,mode text) RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE n numeric;d numeric;lo numeric;twice numeric;BEGIN
 IF NOT COALESCE(m5dev.a02_pair(a,true) AND mode IN('HALF_UP','HALF_EVEN'),false) THEN RAISE EXCEPTION 'A02_L_ROUNDING_INVARIANT';END IF;
 n:=(a->>'numerator')::numeric;d:=(a->>'denominator')::numeric;lo:=div(n,d);twice:=mod(n,d)*2;
 IF twice>d OR (twice=d AND (mode='HALF_UP' OR mod(lo,2)=1)) THEN lo:=lo+1;END IF;
 IF length(lo::text)>4096 THEN RAISE EXCEPTION 'A02_L_ARITHMETIC_LIMIT';END IF;RETURN lo;
END $$;
CREATE FUNCTION m5dev.l_fixed(u numeric,scale int) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE s text;BEGIN
 IF u IS NULL OR u<0 OR u<>trunc(u) OR scale NOT BETWEEN 0 AND 64 OR scale IS NULL OR length(u::text)>4096 THEN RAISE EXCEPTION 'A02_L_ROUNDING_INVARIANT';END IF;
 s:=trunc(u)::text;
 IF scale=0 THEN RETURN s;END IF;
 s:=lpad(s,greatest(length(s),scale+1),'0');RETURN left(s,length(s)-scale)||'.'||right(s,scale);
END $$;
CREATE FUNCTION m5dev.l_money(b numeric,t numeric,g numeric,scale int) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF b IS NULL OR t IS NULL OR g IS NULL OR b<0 OR t<0 OR g<0 OR b+t<>g OR b<>trunc(b) OR t<>trunc(t) OR g<>trunc(g) THEN RAISE EXCEPTION 'A02_L_MONEY_INVARIANT';END IF;
 IF length(b::text)>4096 OR length(t::text)>4096 OR length(g::text)>4096 THEN RAISE EXCEPTION 'A02_L_ARITHMETIC_LIMIT';END IF;
 RETURN jsonb_build_object('baseMinor',trunc(b)::text,'componentMinor',trunc(t)::text,'totalMinor',trunc(g)::text,'base',m5dev.l_fixed(b,scale),'component',m5dev.l_fixed(t,scale),'total',m5dev.l_fixed(g,scale));
END $$;
CREATE FUNCTION m5dev.l_price_line(sale jsonb,cost jsonb,profile jsonb,treatment jsonb,tc jsonb,price jsonb,rc jsonb,stages jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE side text:=m5dev.l_side(treatment);mode text:=profile->>'roundingMode';scale int:=(profile->>'moneyScale')::int;rf jsonb:=treatment->'rateFraction';
 before_price jsonb;current_price jsonb;old_price jsonb;deduction jsonb;v jsonb;s jsonb;a jsonb;trace jsonb:='[]';
 one_q constant jsonb:='{"numerator":"1","denominator":"1"}';u numeric;b numeric;t numeric:=0;g numeric;factor jsonb;
BEGIN
 IF side IS NULL OR NOT m5dev.a02_pair(cost,true) OR (rf IS NOT NULL AND NOT m5dev.a02_pair(rf,true)) THEN RAISE EXCEPTION 'A02_L_TREATMENT_UNRESOLVED';END IF;
 IF price->>'method'='FIXED' THEN
  IF price->>'currency'<>'DST' OR price->>'authoritySide' IS DISTINCT FROM side THEN RAISE EXCEPTION 'A02_L_PRICE_METHOD_INVALID';END IF;
  before_price:=m5dev.a02_decimal_pair(price->>'amount');
  IF price->>'amountMode'='PER_SALE_UNIT' THEN
   IF price->'priceUnit' IS DISTINCT FROM sale->'saleUnit' THEN RAISE EXCEPTION 'A02_L_PRICE_METHOD_INVALID';END IF;
   before_price:=m5dev.l_op(before_price,m5dev.a02_decimal_pair(sale->>'saleQuantity'),'*');
  ELSIF price->>'amountMode' IS DISTINCT FROM 'LINE_TOTAL' THEN RAISE EXCEPTION 'A02_L_PRICE_METHOD_INVALID';END IF;
 ELSIF price->>'method'='MARKUP' THEN
  before_price:=m5dev.l_op(cost,m5dev.l_op(one_q,price->'markupFraction','+'),'*');
  IF side='TOTAL' THEN before_price:=m5dev.l_op(before_price,m5dev.l_op(one_q,rf,'+'),'*');END IF;
 ELSIF price->>'method'='TARGET_MARGIN' THEN
  IF cost->>'numerator'='0' OR m5dev.a02_pair_cmp(price->'targetMarginFraction',one_q)>=0 THEN RAISE EXCEPTION 'A02_L_PRICE_METHOD_INVALID';END IF;
  before_price:=m5dev.l_op(cost,m5dev.l_op(one_q,price->'targetMarginFraction','-'),'/');
  IF side='TOTAL' THEN before_price:=m5dev.l_op(before_price,m5dev.l_op(one_q,rf,'+'),'*');END IF;
 ELSE RAISE EXCEPTION 'A02_L_PRICE_METHOD_INVALID';END IF;
 current_price:=before_price;
 FOR s IN SELECT x FROM jsonb_array_elements(stages)a(x) WHERE (x->'targetSalesLineRefs') @> jsonb_build_array(sale->'salesLineRef') ORDER BY (x->>'ordinal')::bigint LOOP
  old_price:=current_price;
  IF s->>'method'='PERCENT_ON_RUNNING_AUTHORITY' THEN deduction:=m5dev.l_op(old_price,s->'fraction','*');
  ELSIF s->>'method'='FIXED_ON_RUNNING_AUTHORITY' THEN
   SELECT x INTO STRICT a FROM jsonb_array_elements(s->'allocations')q(x) WHERE x->'salesLineRef'=sale->'salesLineRef';
   IF s->>'authoritySide' IS DISTINCT FROM side OR s->>'currency'<>'DST' THEN RAISE EXCEPTION 'A02_L_DISCOUNT_INVALID';END IF;
   deduction:=a->'amount';
  ELSE RAISE EXCEPTION 'A02_L_DISCOUNT_INVALID';END IF;
  IF m5dev.a02_pair_cmp(deduction,old_price)>0 THEN RAISE EXCEPTION 'A02_L_DISCOUNT_INVALID';END IF;
  current_price:=m5dev.l_op(old_price,deduction,'-');
  trace:=trace||jsonb_build_array(jsonb_build_object('discountRef',s->'discountRef','versionRef',s->'versionRef','ordinal',s->'ordinal','method',s->'method','evidenceRef',s->'evidenceRef','before',old_price,'deduction',deduction,'after',current_price));
 END LOOP;
 factor:=m5dev.c_pair(('1'||repeat('0',scale))::numeric,1);u:=m5dev.l_nearest(m5dev.l_op(current_price,factor,'*'),mode);b:=u;g:=u;
 IF treatment->>'kind'='TAX_ADDED' THEN t:=m5dev.l_nearest(m5dev.l_op(m5dev.c_pair(b,1),rf,'*'),mode);g:=b+t;
 ELSIF treatment->>'kind'='TAX_INCLUDED' THEN t:=m5dev.l_nearest(m5dev.l_op(m5dev.c_pair(g,1),m5dev.l_op(rf,m5dev.l_op(one_q,rf,'+'),'/'),'*'),mode);b:=g-t;
 END IF;
 RETURN jsonb_build_object('choiceVersionRef',rc->'choiceVersionRef','selectedRuleVersionRef',price->'versionRef','priceMethod',price->'method','treatmentChoiceReceiptRef',tc->'receiptRef','treatmentRuleVersionRef',treatment->'versionRef','treatment',treatment->'kind','rateFraction',rf,'noChargeReason',CASE WHEN treatment->>'kind'='EXPLICIT_NOT_CHARGED' THEN treatment->'reason' ELSE NULL END,'authoritySide',side,'preDiscountAuthority',before_price,'discountStages',trace,'finalAuthority',current_price,'roundedAuthorityMinor',u::text,'money',m5dev.l_money(b,t,g,scale));
END $$;
CREATE FUNCTION m5dev.l_sum_money(rows_json jsonb,scale int) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE r jsonb;b numeric:=0;t numeric:=0;g numeric:=0;BEGIN
 FOR r IN SELECT x FROM jsonb_array_elements(rows_json)a(x) LOOP
  b:=b+(r->>'baseMinor')::numeric;t:=t+(r->>'componentMinor')::numeric;g:=g+(r->>'totalMinor')::numeric;
  PERFORM m5dev.l_money(b,t,g,scale);
 END LOOP;
 RETURN m5dev.l_money(b,t,g,scale);
END $$;
CREATE FUNCTION m5dev.l_aggregate(ids jsonb,cost jsonb,lines jsonb,scale int) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb;r jsonb;a jsonb;sel jsonb:='[]';groups jsonb:='[]';grp jsonb;refs jsonb;amounts jsonb;m jsonb;total_m jsonb;breakdown_total jsonb;money_rows jsonb:='[]';seen jsonb:='[]';cost_sum jsonb:='{"numerator":"0","denominator":"1"}';unknown boolean:=false;
BEGIN
 IF NOT m5dev.c_refs(ids,1,32) THEN RAISE EXCEPTION 'A02_L_VIEW_MEMBERS';END IF;
 FOR v IN SELECT x FROM jsonb_array_elements(ids)a(x) LOOP
  SELECT x INTO STRICT r FROM jsonb_array_elements(lines)a(x) WHERE x->'salesLineRef'=v;
  sel:=sel||jsonb_build_array(r);
  IF r->'pricing'='null' OR r->'pricing' IS NULL THEN unknown:=true;END IF;
 END LOOP;
 IF scale IS NULL OR unknown OR cost IS NULL OR cost='null' THEN RETURN jsonb_build_object('exactCost',cost,'money',NULL,'treatmentBreakdown',NULL);END IF;
 FOR r IN SELECT x FROM jsonb_array_elements(sel)a(x) LOOP
  IF r->'exactCost' IS NULL OR r->'exactCost'='null' THEN RAISE EXCEPTION 'A02_L_COST_INPUT_UNRESOLVED';END IF;
  cost_sum:=m5dev.l_op(cost_sum,r->'exactCost','+');a:=r->'pricing';
  money_rows:=money_rows||jsonb_build_array(a->'money');
  IF NOT seen @> jsonb_build_array(a->'treatmentRuleVersionRef') THEN
   seen:=seen||jsonb_build_array(a->'treatmentRuleVersionRef');
   SELECT jsonb_agg(x->'salesLineRef' ORDER BY ord),jsonb_agg(x#>'{pricing,money}' ORDER BY ord) INTO refs,amounts FROM jsonb_array_elements(sel)WITH ORDINALITY q(x,ord) WHERE x#>'{pricing,treatmentRuleVersionRef}'=a->'treatmentRuleVersionRef';
   grp:=m5dev.l_sum_money(amounts,scale)||jsonb_build_object('treatmentRuleVersionRef',a->'treatmentRuleVersionRef','treatment',a->'treatment','rateFraction',a->'rateFraction','noChargeReason',a->'noChargeReason','salesLineRefs',refs);
   groups:=groups||jsonb_build_array(grp);
  END IF;
 END LOOP;
 IF cost_sum IS DISTINCT FROM cost THEN RAISE EXCEPTION 'A02_L_ALLOCATION_MISMATCH';END IF;
 total_m:=m5dev.l_sum_money(money_rows,scale);breakdown_total:=m5dev.l_sum_money(groups,scale);
 IF total_m IS DISTINCT FROM breakdown_total THEN RAISE EXCEPTION 'A02_L_TREATMENT_BREAKDOWN';END IF;
 RETURN jsonb_build_object('exactCost',cost,'money',total_m,'treatmentBreakdown',groups);
END $$;
CREATE FUNCTION m5dev.l_expected_sales(i jsonb,c_result jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE p jsonb:=i->'profile';cr jsonb:=c_result->'costResult';cv jsonb:=c_result->'coverage';known boolean:=p->>'kind'='CONFIRMED';scale int:=(p->>'moneyScale')::int;
 issues jsonb:=c_result->'issues';lines jsonb:='[]';sections jsonb:='[]';groups jsonb:='[]';projections jsonb:='[]';scope jsonb;sum_scope jsonb;total_m jsonb;check_m jsonb;
 sale jsonb;id_ref jsonb;rec jsonb;di jsonb;td jsonb;rd jsonb;t jsonb;r jsonb;stage jsonb;target jsonb;v jsonb;line_issues jsonb;price_out jsonb;stages jsonb:=COALESCE(i#>'{discounts,stages}','[]');blocked jsonb:='[]';target_unknown boolean;
BEGIN
 scope:=jsonb_build_object('kind','SALES_ARITHMETIC_ONLY','currency','DST','profileVersionRef',p->'profileVersionRef','costBasisPolicyVersionRef',cr#>'{scope,costBasisPolicyVersionRef}','moneyScale',scale,'exactCost',c_result#>'{scope,exactCost}','money',NULL,'treatmentBreakdown',NULL);
 IF NOT known THEN issues:=issues||jsonb_build_array(jsonb_build_object('code','SELLER_ARITHMETIC_PROFILE_INCOMPLETE','affectedRef',cr->'draftVersionRef'));END IF;
 IF c_result->>'coverageState'='UNKNOWN' THEN
  IF i#>>'{discounts,kind}'='UNKNOWN' THEN issues:=issues||jsonb_build_array(jsonb_build_object('code','DISCOUNT_INVALID','affectedRef',cr->'draftVersionRef'));END IF;
  RETURN jsonb_build_object('kind','A02_SALES_ARITHMETIC_ONLY_V1','algorithmVersion','A02_SALES_ARITHMETIC_RATIONAL_V1','state','INCOMPLETE','compositionResult',c_result,'lines',lines,'sections',sections,'quoteGroups',groups,'projections',projections,'scope',scope,'issues',issues);
 END IF;
 -- Explicit common fixed authority or unresolved target blocks the full stage.
 FOR stage IN SELECT x FROM jsonb_array_elements(stages)a(x) WHERE x->>'method'='FIXED_ON_RUNNING_AUTHORITY' LOOP
  target_unknown:=false;
  FOR target IN SELECT x FROM jsonb_array_elements(stage->'targetSalesLineRefs')a(x) LOOP
   SELECT x INTO di FROM jsonb_array_elements(i->'lineDecisions')a(x) WHERE x->'salesLineRef'=target;
   IF di#>>'{treatmentChoice,kind}' IS DISTINCT FROM 'SELECTED' THEN target_unknown:=true;
   ELSE SELECT x INTO STRICT t FROM jsonb_array_elements(i->'treatmentRules')a(x) WHERE x->'versionRef'=di#>'{treatmentChoice,treatmentRuleVersionRef}';
    IF m5dev.l_side(t) IS DISTINCT FROM stage->>'authoritySide' THEN RAISE EXCEPTION 'A02_L_DISCOUNT_INVALID';END IF;
   END IF;
  END LOOP;
  IF target_unknown THEN blocked:=blocked||(stage->'targetSalesLineRefs');END IF;
 END LOOP;
 FOR id_ref IN SELECT x FROM jsonb_array_elements(cv->'additiveSalesLineRefs')a(x) LOOP
  SELECT x INTO STRICT sale FROM jsonb_array_elements(i#>'{composition,coverage,salesLines}')a(x) WHERE x->'salesLineRef'=id_ref;
  SELECT x INTO STRICT rec FROM jsonb_array_elements(cr->'recipientCosts')a(x) WHERE x->'salesLineRef'=id_ref;
  line_issues:='[]';price_out:=NULL;t:=NULL;r:=NULL;td:=NULL;rd:=NULL;
  IF NOT known THEN line_issues:=line_issues||jsonb_build_array(jsonb_build_object('code','SELLER_ARITHMETIC_PROFILE_INCOMPLETE','affectedRef',id_ref));
  ELSE
   SELECT x INTO STRICT di FROM jsonb_array_elements(i->'lineDecisions')a(x) WHERE x->'salesLineRef'=id_ref;
   td:=di->'treatmentChoice';rd:=di->'ruleChoice';
   IF td->>'kind'='SELECTED' THEN SELECT x INTO STRICT t FROM jsonb_array_elements(i->'treatmentRules')a(x) WHERE x->'versionRef'=td->'treatmentRuleVersionRef';
   ELSE line_issues:=line_issues||jsonb_build_array(jsonb_build_object('code','TREATMENT_UNRESOLVED','affectedRef',id_ref));END IF;
   IF rd->>'kind'='SELECTED' THEN SELECT x INTO STRICT r FROM jsonb_array_elements(i->'priceRules')a(x) WHERE x->'versionRef'=rd->'selectedRuleVersionRef';
   ELSE line_issues:=line_issues||jsonb_build_array(jsonb_build_object('code','RULE_CHOICE_REQUIRED','affectedRef',id_ref));END IF;
   -- Selected method validation isn't hidden by unrelated UNKNOWN cost.
   IF r->>'method'='FIXED' AND ((r->>'amountMode'='PER_SALE_UNIT' AND r->'priceUnit' IS DISTINCT FROM sale->'saleUnit') OR (t IS NOT NULL AND r->>'authoritySide' IS DISTINCT FROM m5dev.l_side(t))) THEN RAISE EXCEPTION 'A02_L_PRICE_METHOD_INVALID';END IF;
   IF r->>'method'='TARGET_MARGIN' AND rec#>>'{exactCost,numerator}'='0' THEN RAISE EXCEPTION 'A02_L_PRICE_METHOD_INVALID';END IF;
  END IF;
  IF rec->'exactCost' IS NULL OR rec->'exactCost'='null' THEN line_issues:=line_issues||jsonb_build_array(jsonb_build_object('code','COST_INPUT_UNRESOLVED','affectedRef',id_ref));END IF;
  IF i#>>'{discounts,kind}'='UNKNOWN' OR blocked @> jsonb_build_array(id_ref) THEN line_issues:=line_issues||jsonb_build_array(jsonb_build_object('code','DISCOUNT_INVALID','affectedRef',id_ref));END IF;
  IF line_issues='[]' THEN price_out:=m5dev.l_price_line(sale,rec->'exactCost',p,t,td,r,rd,stages);END IF;
  lines:=lines||jsonb_build_array(jsonb_build_object('salesLineRef',id_ref,'sectionRef',sale->'sectionRef','saleQuantity',sale->'saleQuantity','saleUnit',sale->'saleUnit','exactCost',rec->'exactCost','state',CASE WHEN price_out IS NULL THEN 'INCOMPLETE' ELSE 'CALCULATED' END,'pricing',price_out,'issues',line_issues));
  issues:=issues||line_issues;
 END LOOP;
 FOR v IN SELECT x FROM jsonb_array_elements(cv->'sections')a(x) LOOP sections:=sections||jsonb_build_array(jsonb_build_object('sectionRef',v->'sectionRef','salesLineRefs',v->'salesLineRefs')||m5dev.l_aggregate(v->'salesLineRefs',v->'exactCost',lines,scale));END LOOP;
 FOR v IN SELECT x FROM jsonb_array_elements(cv->'quoteGroups')a(x) LOOP groups:=groups||jsonb_build_array(jsonb_build_object('quoteGroupRef',v->'quoteGroupRef','salesLineRefs',v->'salesLineRefs')||m5dev.l_aggregate(v->'salesLineRefs',v->'exactCost',lines,scale));END LOOP;
 FOR v IN SELECT x FROM jsonb_array_elements(cv->'projections')a(x) LOOP projections:=projections||jsonb_build_array(jsonb_build_object('projectionRef',v->'projectionRef','kind','NON_ADDITIVE','salesLineRefs',v->'salesLineRefs')||m5dev.l_aggregate(v->'salesLineRefs',v->'exactCost',lines,scale));END LOOP;
 IF c_result->>'state'='CALCULATED' AND issues='[]' THEN
  sum_scope:=m5dev.l_aggregate(cv->'additiveSalesLineRefs',c_result#>'{scope,exactCost}',lines,scale);total_m:=sum_scope->'money';
  IF total_m IS NULL OR total_m='null' OR scale IS NULL THEN RAISE EXCEPTION 'A02_L_SCOPE_INVARIANT';END IF;
  SELECT m5dev.l_sum_money(jsonb_agg(x->'money' ORDER BY ord),scale) INTO check_m FROM jsonb_array_elements(sections)WITH ORDINALITY a(x,ord);
  IF check_m IS DISTINCT FROM total_m THEN RAISE EXCEPTION 'A02_L_SECTION_CONSERVATION';END IF;
  SELECT m5dev.l_sum_money(jsonb_agg(x->'money' ORDER BY ord),scale) INTO check_m FROM jsonb_array_elements(groups)WITH ORDINALITY a(x,ord);
  IF check_m IS DISTINCT FROM total_m THEN RAISE EXCEPTION 'A02_L_GROUP_CONSERVATION';END IF;
  scope:=scope||sum_scope;
 END IF;
 RETURN jsonb_build_object('kind','A02_SALES_ARITHMETIC_ONLY_V1','algorithmVersion','A02_SALES_ARITHMETIC_RATIONAL_V1','state',CASE WHEN scope->'money'='null' THEN 'INCOMPLETE' ELSE 'CALCULATED' END,'compositionResult',c_result,'lines',lines,'sections',sections,'quoteGroups',groups,'projections',projections,'scope',scope,'issues',issues);
END $$;

-- Independent synthetic immutable seller configuration, closed rule catalog,
-- discount and pricing plans. Runtime can never write source terms.
CREATE TABLE m5dev.fixture_l_seller_profile_version(
 profile_version_ref uuid PRIMARY KEY REFERENCES m5dev.fixture_seller_profile(id) ON UPDATE RESTRICT ON DELETE RESTRICT,seller_ref uuid NOT NULL,
 cost_basis_policy_version_ref uuid NOT NULL,tax_treatment_policy_version_ref uuid NOT NULL,money_scale integer NOT NULL CHECK(money_scale BETWEEN 0 AND 64),rounding_mode text NOT NULL CHECK(rounding_mode IN('HALF_UP','HALF_EVEN')),configuration_evidence_ref uuid NOT NULL,
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until)),is_current boolean NOT NULL,CHECK(valid_from<valid_until),
 FOREIGN KEY(cost_basis_policy_version_ref,profile_version_ref) REFERENCES m5dev.fixture_a02_policy(id,seller_profile_ref) ON UPDATE RESTRICT ON DELETE RESTRICT);
CREATE TABLE m5dev.fixture_l_treatment_rule_version(
 id uuid PRIMARY KEY,profile_version_ref uuid NOT NULL REFERENCES m5dev.fixture_l_seller_profile_version(profile_version_ref) ON UPDATE RESTRICT ON DELETE RESTRICT,valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until)),is_current boolean NOT NULL,rule_snapshot jsonb NOT NULL CHECK(jsonb_typeof(rule_snapshot)='object' AND octet_length(rule_snapshot::text)<=32768),CHECK(valid_from<valid_until));
CREATE TABLE m5dev.fixture_l_price_rule_version(
 id uuid PRIMARY KEY,profile_version_ref uuid NOT NULL REFERENCES m5dev.fixture_l_seller_profile_version(profile_version_ref) ON UPDATE RESTRICT ON DELETE RESTRICT,valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until)),is_current boolean NOT NULL,rule_snapshot jsonb NOT NULL CHECK(jsonb_typeof(rule_snapshot)='object' AND octet_length(rule_snapshot::text)<=32768),CHECK(valid_from<valid_until));
CREATE TABLE m5dev.fixture_l_catalog_version(
 id uuid PRIMARY KEY,profile_version_ref uuid NOT NULL REFERENCES m5dev.fixture_l_seller_profile_version(profile_version_ref),is_current boolean NOT NULL,valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until)),treatment_rule_refs uuid[] NOT NULL CHECK(cardinality(treatment_rule_refs)<=128),price_rule_refs uuid[] NOT NULL CHECK(cardinality(price_rule_refs)<=128),catalog_digest text NOT NULL CHECK(m5dev.digest_text(catalog_digest)),CHECK(valid_from<valid_until),UNIQUE(id,profile_version_ref));
-- The independently sealed current catalog is the sole effective universe
-- under this exact profile. Standalone staged versions are not candidates.
-- Fixture operator must explicitly retire before a new catalog can be current;
-- old pricing plan/catalog remains immutable and cannot be selected as current.
CREATE UNIQUE INDEX fixture_l_one_current_catalog ON m5dev.fixture_l_catalog_version(profile_version_ref) WHERE is_current;
CREATE TABLE m5dev.fixture_l_discount_plan_version(
 id uuid PRIMARY KEY,profile_version_ref uuid NOT NULL,catalog_id uuid NOT NULL,composition_plan_id uuid NOT NULL REFERENCES m5dev.fixture_c_plan_version(id),is_current boolean NOT NULL,valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until)),stages jsonb NOT NULL CHECK(m5dev.c_array(stages,0,128) AND octet_length(stages::text)<=4194304),evidence_ref uuid NOT NULL,CHECK(valid_from<valid_until),FOREIGN KEY(catalog_id,profile_version_ref) REFERENCES m5dev.fixture_l_catalog_version(id,profile_version_ref),UNIQUE(id,profile_version_ref,catalog_id,composition_plan_id));
CREATE TABLE m5dev.fixture_l_pricing_plan_version(
 id uuid PRIMARY KEY,profile_version_ref uuid NOT NULL,catalog_id uuid NOT NULL,composition_plan_id uuid NOT NULL,discount_plan_id uuid NOT NULL,is_current boolean NOT NULL,valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until)),line_contexts jsonb NOT NULL CHECK(m5dev.c_array(line_contexts,1,32) AND octet_length(line_contexts::text)<=262144),plan_digest text NOT NULL CHECK(m5dev.digest_text(plan_digest)),CHECK(valid_from<valid_until),FOREIGN KEY(discount_plan_id,profile_version_ref,catalog_id,composition_plan_id) REFERENCES m5dev.fixture_l_discount_plan_version(id,profile_version_ref,catalog_id,composition_plan_id));

CREATE FUNCTION m5dev.l_guard_profile() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.fixture_seller_profile s WHERE s.id=NEW.profile_version_ref AND s.seller_ref=NEW.seller_ref AND s.currency='DST') THEN RAISE EXCEPTION 'A02_L_SELLER_PROFILE_LINK';END IF;RETURN NEW;
END $$;
CREATE TRIGGER exact_l_profile BEFORE INSERT ON m5dev.fixture_l_seller_profile_version FOR EACH ROW EXECUTE FUNCTION m5dev.l_guard_profile();
CREATE FUNCTION m5dev.l_rule_common(v jsonb,p m5dev.fixture_l_seller_profile_version,rule_id uuid,v_from timestamptz,v_until timestamptz) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT COALESCE(v->'versionRef'=to_jsonb(rule_id) AND v->'sellerRef'=to_jsonb(p.seller_ref) AND v->'profileVersionRef'=to_jsonb(p.profile_version_ref) AND m5dev.a02_uuid(v->'evidenceRef') AND m5dev.a02_stamp(v->'validFrom',v_from) AND m5dev.a02_stamp(v->'validUntil',v_until),false)
$$;
CREATE FUNCTION m5dev.l_guard_treatment_rule() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb:=NEW.rule_snapshot;p m5dev.fixture_l_seller_profile_version%ROWTYPE;k text[]:=ARRAY['versionRef','sellerRef','profileVersionRef','evidenceRef','validFrom','validUntil','taxTreatmentPolicyVersionRef','kind'];BEGIN
 SELECT * INTO STRICT p FROM m5dev.fixture_l_seller_profile_version WHERE profile_version_ref=NEW.profile_version_ref;
 IF NOT m5dev.l_rule_common(v,p,NEW.id,NEW.valid_from,NEW.valid_until) OR v->'taxTreatmentPolicyVersionRef' IS DISTINCT FROM to_jsonb(p.tax_treatment_policy_version_ref) THEN RAISE EXCEPTION 'A02_L_TREATMENT_SCOPE';END IF;
 IF v->>'kind' IN ('TAX_ADDED','TAX_INCLUDED') THEN
  IF NOT COALESCE(m5dev.a02_object(v,k||ARRAY['rateFraction']) AND m5dev.a02_pair(v->'rateFraction',true),false) THEN RAISE EXCEPTION 'A02_L_TREATMENT_RULE';END IF;
 ELSIF v->>'kind'='EXPLICIT_NOT_CHARGED' THEN
  IF NOT COALESCE(m5dev.a02_object(v,k||ARRAY['reason']) AND m5dev.c_reason(v->'reason'),false) THEN RAISE EXCEPTION 'A02_L_TREATMENT_RULE';END IF;
 ELSE RAISE EXCEPTION 'A02_L_TREATMENT_RULE';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER exact_l_treatment_rule BEFORE INSERT ON m5dev.fixture_l_treatment_rule_version FOR EACH ROW EXECUTE FUNCTION m5dev.l_guard_treatment_rule();
CREATE FUNCTION m5dev.l_guard_price_rule() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb:=NEW.rule_snapshot;p m5dev.fixture_l_seller_profile_version%ROWTYPE;k text[]:=ARRAY['versionRef','sellerRef','profileVersionRef','evidenceRef','validFrom','validUntil','eligibility','currency','method'];one_q constant jsonb:='{"numerator":"1","denominator":"1"}';BEGIN
 SELECT * INTO STRICT p FROM m5dev.fixture_l_seller_profile_version WHERE profile_version_ref=NEW.profile_version_ref;
 IF NOT m5dev.l_rule_common(v,p,NEW.id,NEW.valid_from,NEW.valid_until) OR v->'eligibility' IS DISTINCT FROM '"UNRESTRICTED"'::jsonb OR v->'currency' IS DISTINCT FROM '"DST"'::jsonb THEN RAISE EXCEPTION 'A02_L_PRICE_RULE_SCOPE';END IF;
 IF v->>'method'='FIXED' THEN
  k:=k||ARRAY['amount','amountMode','authoritySide'];
  IF v->>'amountMode'='PER_SALE_UNIT' THEN k:=k||ARRAY['priceUnit'];IF NOT m5dev.c_unit(v->'priceUnit') THEN RAISE EXCEPTION 'A02_L_PRICE_RULE';END IF;
  ELSIF v->>'amountMode' IS DISTINCT FROM 'LINE_TOTAL' THEN RAISE EXCEPTION 'A02_L_PRICE_RULE';END IF;
  IF NOT COALESCE(m5dev.a02_object(v,k) AND m5dev.a02_decimal(v->'amount',true) AND v->>'authoritySide' IN('BASE','TOTAL','BASE_AND_TOTAL'),false) THEN RAISE EXCEPTION 'A02_L_PRICE_RULE';END IF;
 ELSIF v->>'method'='MARKUP' THEN
  IF NOT COALESCE(m5dev.a02_object(v,k||ARRAY['markupFraction']) AND m5dev.a02_pair(v->'markupFraction',true),false) THEN RAISE EXCEPTION 'A02_L_PRICE_RULE';END IF;
 ELSIF v->>'method'='TARGET_MARGIN' THEN
  IF NOT COALESCE(m5dev.a02_object(v,k||ARRAY['targetMarginFraction']) AND m5dev.a02_pair(v->'targetMarginFraction',true),false) THEN RAISE EXCEPTION 'A02_L_PRICE_RULE';END IF;
  IF m5dev.a02_pair_cmp(v->'targetMarginFraction',one_q)>=0 THEN RAISE EXCEPTION 'A02_L_PRICE_RULE';END IF;
 ELSE RAISE EXCEPTION 'A02_L_PRICE_RULE';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER exact_l_price_rule BEFORE INSERT ON m5dev.fixture_l_price_rule_version FOR EACH ROW EXECUTE FUNCTION m5dev.l_guard_price_rule();

CREATE FUNCTION m5dev.l_ordered_uuid_array(refs uuid[]) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT COALESCE(cardinality(refs)<=128 AND NOT EXISTS(SELECT 1 FROM unnest(refs)a(x) WHERE x IS NULL)
 AND (SELECT count(DISTINCT x) FROM unnest(refs)a(x))=cardinality(refs)
 AND refs=ARRAY(SELECT x FROM unnest(refs)a(x) ORDER BY x::text COLLATE "C"),false)
$$;
CREATE FUNCTION m5dev.l_guard_catalog() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT m5dev.l_ordered_uuid_array(NEW.treatment_rule_refs) OR NOT m5dev.l_ordered_uuid_array(NEW.price_rule_refs)
 OR cardinality(NEW.treatment_rule_refs)<>(SELECT count(*) FROM m5dev.fixture_l_treatment_rule_version WHERE profile_version_ref=NEW.profile_version_ref AND id=ANY(NEW.treatment_rule_refs))
 OR cardinality(NEW.price_rule_refs)<>(SELECT count(*) FROM m5dev.fixture_l_price_rule_version WHERE profile_version_ref=NEW.profile_version_ref AND id=ANY(NEW.price_rule_refs))
 OR NEW.catalog_digest IS DISTINCT FROM m5dev.c_digest(jsonb_build_object('profileVersionRef',NEW.profile_version_ref,'treatmentRuleVersionRefs',to_jsonb(NEW.treatment_rule_refs),'priceRuleVersionRefs',to_jsonb(NEW.price_rule_refs))) THEN RAISE EXCEPTION 'A02_L_CATALOG_SCOPE';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER exact_l_catalog BEFORE INSERT ON m5dev.fixture_l_catalog_version FOR EACH ROW EXECUTE FUNCTION m5dev.l_guard_catalog();

CREATE FUNCTION m5dev.l_guard_discount_plan() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE c m5dev.fixture_c_plan_version%ROWTYPE;s jsonb;a jsonb;v jsonb;target jsonb;all_sales jsonb;ids jsonb:='[]';vers jsonb:='[]';ordinal_pairs text[]:='{}';key text;ordinal text;actual jsonb;total jsonb;one_q constant jsonb:='{"numerator":"1","denominator":"1"}';z constant jsonb:='{"numerator":"0","denominator":"1"}';k text[]:=ARRAY['discountRef','versionRef','ordinal','targetSalesLineRefs','evidenceRef','method'];
BEGIN
 SELECT * INTO STRICT c FROM m5dev.fixture_c_plan_version WHERE id=NEW.composition_plan_id;
 IF c.seller_profile_version_id IS DISTINCT FROM NEW.profile_version_ref OR c.template#>>'{coverage,kind}'<>'EXPLICIT' THEN RAISE EXCEPTION 'A02_L_DISCOUNT_SCOPE';END IF;
 SELECT jsonb_agg(x->'salesLineRef') INTO all_sales FROM jsonb_array_elements(c.template#>'{coverage,salesLines}')a(x);
 FOR s IN SELECT x FROM jsonb_array_elements(NEW.stages)a(x) LOOP
  IF NOT COALESCE(m5dev.a02_uuid(s->'discountRef') AND m5dev.a02_uuid(s->'versionRef') AND m5dev.a02_uuid(s->'evidenceRef') AND m5dev.c_refs(s->'targetSalesLineRefs',1,32) AND all_sales @> (s->'targetSalesLineRefs') AND jsonb_typeof(s->'ordinal')='number' AND (s->>'ordinal') ~ '^(0|[1-9][0-9]{0,15})$' AND NOT ids @> jsonb_build_array(s->'discountRef') AND NOT vers @> jsonb_build_array(s->'versionRef'),false) THEN RAISE EXCEPTION 'A02_L_DISCOUNT_STAGE';END IF;
  ordinal:=s->>'ordinal';IF ordinal::numeric>9007199254740991 THEN RAISE EXCEPTION 'A02_L_DISCOUNT_STAGE';END IF;
  ids:=ids||jsonb_build_array(s->'discountRef');vers:=vers||jsonb_build_array(s->'versionRef');
  FOR target IN SELECT x FROM jsonb_array_elements(s->'targetSalesLineRefs')a(x) LOOP
   key:=(target#>>'{}')||':'||ordinal;
   IF key=ANY(ordinal_pairs) OR (SELECT count(*) FROM unnest(ordinal_pairs)q(x) WHERE split_part(x,':',1)=target#>>'{}')>=32 THEN RAISE EXCEPTION 'A02_L_DISCOUNT_ORDER';END IF;
   ordinal_pairs:=array_append(ordinal_pairs,key);
  END LOOP;
  IF s->>'method'='PERCENT_ON_RUNNING_AUTHORITY' THEN
   IF NOT COALESCE(m5dev.a02_object(s,k||ARRAY['fraction']) AND m5dev.a02_pair(s->'fraction',true),false) THEN RAISE EXCEPTION 'A02_L_DISCOUNT_STAGE';END IF;
   IF m5dev.a02_pair_cmp(s->'fraction',one_q)>0 THEN RAISE EXCEPTION 'A02_L_DISCOUNT_STAGE';END IF;
  ELSIF s->>'method'='FIXED_ON_RUNNING_AUTHORITY' THEN
   IF NOT COALESCE(m5dev.a02_object(s,k||ARRAY['currency','authoritySide','totalAmount','allocations']) AND s->'currency'='"DST"'::jsonb AND s->>'authoritySide' IN('BASE','TOTAL','BASE_AND_TOTAL') AND m5dev.a02_pair(s->'totalAmount',true) AND m5dev.c_array(s->'allocations',1,32),false) THEN RAISE EXCEPTION 'A02_L_DISCOUNT_STAGE';END IF;
   actual:='[]';total:=z;
   FOR a IN SELECT x FROM jsonb_array_elements(s->'allocations')q(x) LOOP
    IF NOT COALESCE(m5dev.a02_object(a,ARRAY['salesLineRef','amount']) AND m5dev.a02_uuid(a->'salesLineRef') AND m5dev.a02_pair(a->'amount',true) AND NOT actual @> jsonb_build_array(a->'salesLineRef'),false) THEN RAISE EXCEPTION 'A02_L_DISCOUNT_ALLOCATION';END IF;
    actual:=actual||jsonb_build_array(a->'salesLineRef');total:=m5dev.l_op(total,a->'amount','+');
   END LOOP;
   IF NOT m5dev.c_same_set(actual,s->'targetSalesLineRefs') OR total IS DISTINCT FROM s->'totalAmount' THEN RAISE EXCEPTION 'A02_L_DISCOUNT_ALLOCATION';END IF;
  ELSE RAISE EXCEPTION 'A02_L_DISCOUNT_STAGE';END IF;
 END LOOP;
 RETURN NEW;END $$;
CREATE TRIGGER exact_l_discount_plan BEFORE INSERT ON m5dev.fixture_l_discount_plan_version FOR EACH ROW EXECUTE FUNCTION m5dev.l_guard_discount_plan();
CREATE FUNCTION m5dev.l_na(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT COALESCE(m5dev.a02_object(v,ARRAY['kind','reason','evidenceRef']) AND v->'kind'='"EXPLICIT_NOT_APPLICABLE"'::jsonb AND m5dev.c_reason(v->'reason') AND m5dev.a02_uuid(v->'evidenceRef'),false)
$$;
CREATE FUNCTION m5dev.l_guard_pricing_plan() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE c m5dev.fixture_c_plan_version%ROWTYPE;p m5dev.fixture_l_seller_profile_version%ROWTYPE;v jsonb;sale jsonb;refs jsonb:='[]';expected jsonb;BEGIN
 SELECT * INTO STRICT c FROM m5dev.fixture_c_plan_version WHERE id=NEW.composition_plan_id;
 SELECT * INTO STRICT p FROM m5dev.fixture_l_seller_profile_version WHERE profile_version_ref=NEW.profile_version_ref;
 IF c.seller_profile_version_id IS DISTINCT FROM p.profile_version_ref OR c.cost_basis_policy_version_id IS DISTINCT FROM p.cost_basis_policy_version_ref OR c.template#>>'{coverage,kind}'<>'EXPLICIT' THEN RAISE EXCEPTION 'A02_L_PRICING_PLAN_SCOPE';END IF;
 FOR v IN SELECT x FROM jsonb_array_elements(NEW.line_contexts)a(x) LOOP
  IF NOT COALESCE(m5dev.a02_object(v,ARRAY['salesLineRef','saleQuantity','saleUnit','segment','category','brand']) AND m5dev.a02_uuid(v->'salesLineRef') AND m5dev.a02_decimal(v->'saleQuantity',false) AND m5dev.c_unit(v->'saleUnit') AND m5dev.l_na(v->'segment') AND m5dev.l_na(v->'category') AND m5dev.l_na(v->'brand') AND NOT refs @> jsonb_build_array(v->'salesLineRef'),false) THEN RAISE EXCEPTION 'A02_L_PRICING_CONTEXT';END IF;
  SELECT x INTO STRICT sale FROM jsonb_array_elements(c.template#>'{coverage,salesLines}')a(x) WHERE x->'salesLineRef'=v->'salesLineRef';
  IF sale->'saleQuantity' IS DISTINCT FROM v->'saleQuantity' OR sale->'saleUnit' IS DISTINCT FROM v->'saleUnit' THEN RAISE EXCEPTION 'A02_L_PRICING_CONTEXT';END IF;
  refs:=refs||jsonb_build_array(v->'salesLineRef');
 END LOOP;
 SELECT jsonb_agg(x->'salesLineRef' ORDER BY (x->>'salesLineRef') COLLATE "C") INTO expected FROM jsonb_array_elements(c.template#>'{coverage,salesLines}')a(x);
 IF refs IS DISTINCT FROM expected OR NEW.plan_digest IS DISTINCT FROM m5dev.c_digest(jsonb_build_object('profileVersionRef',NEW.profile_version_ref,'catalogVersionRef',NEW.catalog_id,'compositionPlanVersionRef',NEW.composition_plan_id,'discountPlanVersionRef',NEW.discount_plan_id,'lineContexts',NEW.line_contexts)) THEN RAISE EXCEPTION 'A02_L_PRICING_PLAN_SCOPE';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER exact_l_pricing_plan BEFORE INSERT ON m5dev.fixture_l_pricing_plan_version FOR EACH ROW EXECUTE FUNCTION m5dev.l_guard_pricing_plan();
CREATE FUNCTION m5dev.l_fixture_mutation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN IF current_user='stdu_runtime' OR (to_jsonb(NEW)-'is_current') IS DISTINCT FROM (to_jsonb(OLD)-'is_current') THEN RAISE EXCEPTION 'A02_L_FIXTURE_IMMUTABLE';END IF; IF NOT OLD.is_current AND NEW.is_current THEN RAISE EXCEPTION 'A02_L_FIXTURE_RETIRED';END IF; RETURN NEW;END $$;

-- Exact server-visible plan materialization: identity and every source value
-- from sealed fixture rows, not request payload or a supplied cost result.
CREATE FUNCTION m5dev.l_profile_snapshot(p m5dev.fixture_l_seller_profile_version) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT jsonb_build_object('kind','CONFIRMED','sellerRef',p.seller_ref,'profileVersionRef',p.profile_version_ref,'calculationCurrency','DST','moneyScale',p.money_scale,'roundingMode',p.rounding_mode,'taxTreatmentPolicyVersionRef',p.tax_treatment_policy_version_ref,'costBasisPolicyVersionRef',p.cost_basis_policy_version_ref,'configurationEvidenceRef',p.configuration_evidence_ref,'validFrom',m5dev.utc_text(p.valid_from),'validUntil',m5dev.utc_text(p.valid_until))
$$;
CREATE FUNCTION m5dev.l_rule_valid(v jsonb,at timestamptz) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT COALESCE(at>=(v->>'validFrom')::timestamptz AND (v->'validUntil'='null' OR at<(v->>'validUntil')::timestamptz),false)
$$;
CREATE FUNCTION m5dev.l_candidate_refs(ps jsonb,ctx jsonb,t jsonb,at timestamptz) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT COALESCE(jsonb_agg(x->'versionRef' ORDER BY (x->>'versionRef') COLLATE "C"),'[]')
 FROM jsonb_array_elements(ps->'priceRules')a(x)
 WHERE m5dev.l_rule_valid(x,at) AND (x->>'method'<>'FIXED' OR
  ((x->>'amountMode'='LINE_TOTAL' OR x->'priceUnit'=ctx->'saleUnit')
  AND (t IS NULL OR x->>'authoritySide'=m5dev.l_side(t))))
$$;
CREATE FUNCTION m5dev.l_unknown_choice(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT COALESCE(m5dev.a02_object(v,ARRAY['kind','reason','evidenceRef']) AND v->'kind'='"UNKNOWN"'::jsonb AND m5dev.c_reason(v->'reason') AND m5dev.a02_uuid(v->'evidenceRef'),false)
$$;
CREATE FUNCTION m5dev.l_check_adoption(ps jsonb,receipt jsonb,decision timestamptz,actual_now timestamptz) RETURNS void LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb;ctx jsonb;tc jsonb;rc jsonb;dc jsonb;s jsonb;t jsonb;r jsonb;target jsonb;ids jsonb:='[]';lines jsonb:='[]';expected jsonb;new_id jsonb;BEGIN
 IF NOT COALESCE(m5dev.a02_object(receipt,ARRAY['planAdoptionRef','lineDecisions','discountChoice']) AND m5dev.a02_uuid(receipt->'planAdoptionRef') AND m5dev.c_array(receipt->'lineDecisions',1,32),false) THEN RAISE EXCEPTION 'A02_L_ADOPTION_RECEIPT';END IF;
 ids:=jsonb_build_array(receipt->'planAdoptionRef');
 FOR v IN SELECT x FROM jsonb_array_elements(receipt->'lineDecisions')a(x) LOOP
  IF NOT COALESCE(m5dev.a02_object(v,ARRAY['salesLineRef','treatmentChoice','ruleChoice']) AND m5dev.a02_uuid(v->'salesLineRef') AND NOT lines @> jsonb_build_array(v->'salesLineRef'),false) THEN RAISE EXCEPTION 'A02_L_LINE_DECISIONS';END IF;
  lines:=lines||jsonb_build_array(v->'salesLineRef');
  SELECT x INTO STRICT ctx FROM jsonb_array_elements(ps#>'{pricingPlan,lineContexts}')a(x) WHERE x->'salesLineRef'=v->'salesLineRef';
  tc:=v->'treatmentChoice';rc:=v->'ruleChoice';t:=NULL;
  IF tc->>'kind'='SELECTED' THEN
   IF NOT COALESCE(m5dev.a02_object(tc,ARRAY['kind','treatmentRuleVersionRef','evidenceRef','reason','receiptRef']) AND m5dev.a02_uuid(tc->'treatmentRuleVersionRef') AND m5dev.a02_uuid(tc->'evidenceRef') AND m5dev.c_reason(tc->'reason') AND m5dev.a02_uuid(tc->'receiptRef'),false) THEN RAISE EXCEPTION 'A02_L_TREATMENT_CHOICE';END IF;
   SELECT x INTO STRICT t FROM jsonb_array_elements(ps->'treatmentRules')a(x) WHERE x->'versionRef'=tc->'treatmentRuleVersionRef';
   IF t->'evidenceRef' IS DISTINCT FROM tc->'evidenceRef' THEN RAISE EXCEPTION 'A02_L_TREATMENT_EVIDENCE';END IF;
   IF NOT m5dev.l_rule_valid(t,decision) OR NOT m5dev.l_rule_valid(t,actual_now) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_L_TREATMENT_STALE';END IF;
   new_id:=tc->'receiptRef';
  ELSE IF NOT m5dev.l_unknown_choice(tc) THEN RAISE EXCEPTION 'A02_L_TREATMENT_CHOICE';END IF;new_id:=tc->'evidenceRef';END IF;
  IF ids @> jsonb_build_array(new_id) THEN RAISE EXCEPTION 'A02_L_RECEIPT_ALIAS';END IF;ids:=ids||jsonb_build_array(new_id);
  IF rc->>'kind'='SELECTED' THEN
   IF NOT COALESCE(m5dev.a02_object(rc,ARRAY['kind','selectedRuleVersionRef','candidateRuleVersionRefs','ruleEvidenceRef','reason','choiceVersionRef']) AND m5dev.a02_uuid(rc->'selectedRuleVersionRef') AND m5dev.c_refs(rc->'candidateRuleVersionRefs',1,128) AND m5dev.a02_uuid(rc->'ruleEvidenceRef') AND m5dev.a02_uuid(rc->'choiceVersionRef') AND m5dev.c_reason(rc->'reason') AND (rc->'candidateRuleVersionRefs') @> jsonb_build_array(rc->'selectedRuleVersionRef'),false) THEN RAISE EXCEPTION 'A02_L_RULE_CHOICE';END IF;
   SELECT x INTO STRICT r FROM jsonb_array_elements(ps->'priceRules')a(x) WHERE x->'versionRef'=rc->'selectedRuleVersionRef';
   IF r->'evidenceRef' IS DISTINCT FROM rc->'ruleEvidenceRef' THEN RAISE EXCEPTION 'A02_L_RULE_EVIDENCE';END IF;
   IF r->>'method'='FIXED' AND ((r->>'amountMode'='PER_SALE_UNIT' AND r->'priceUnit' IS DISTINCT FROM ctx->'saleUnit') OR (t IS NOT NULL AND r->>'authoritySide' IS DISTINCT FROM m5dev.l_side(t))) THEN RAISE EXCEPTION 'A02_L_PRICE_METHOD_INVALID';END IF;
   IF NOT m5dev.l_rule_valid(r,decision) OR NOT m5dev.l_rule_valid(r,actual_now) OR rc->'candidateRuleVersionRefs' IS DISTINCT FROM m5dev.l_candidate_refs(ps,ctx,t,decision) OR rc->'candidateRuleVersionRefs' IS DISTINCT FROM m5dev.l_candidate_refs(ps,ctx,t,actual_now) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_L_RULE_CANDIDATES_STALE';END IF;
   new_id:=rc->'choiceVersionRef';
  ELSE IF NOT m5dev.l_unknown_choice(rc) THEN RAISE EXCEPTION 'A02_L_RULE_CHOICE';END IF;new_id:=rc->'evidenceRef';END IF;
  IF ids @> jsonb_build_array(new_id) THEN RAISE EXCEPTION 'A02_L_RECEIPT_ALIAS';END IF;ids:=ids||jsonb_build_array(new_id);
 END LOOP;
 SELECT jsonb_agg(x->'salesLineRef' ORDER BY ord) INTO expected FROM jsonb_array_elements(ps#>'{pricingPlan,lineContexts}')WITH ORDINALITY a(x,ord);
 IF lines IS DISTINCT FROM expected THEN RAISE EXCEPTION 'A02_L_LINE_DECISIONS';END IF;
 dc:=receipt->'discountChoice';
 IF dc->>'kind'='SELECTED' THEN
  IF NOT COALESCE(m5dev.a02_object(dc,ARRAY['kind','discountPlanVersionRef','evidenceRef','reason','receiptRef']) AND dc->'discountPlanVersionRef'=ps->'discountPlanId' AND dc->'evidenceRef'=ps#>'{discountPlan,evidenceRef}' AND m5dev.a02_uuid(dc->'receiptRef') AND m5dev.c_reason(dc->'reason'),false) THEN RAISE EXCEPTION 'A02_L_DISCOUNT_CHOICE';END IF;
  -- Explicit selected known treatment compatibility is checked even before
  -- arithmetic, an unknown treatment leaves the shared stage unresolved.
  FOR s IN SELECT x FROM jsonb_array_elements(ps#>'{discountPlan,stages}')a(x) WHERE x->>'method'='FIXED_ON_RUNNING_AUTHORITY' LOOP
   FOR target IN SELECT x FROM jsonb_array_elements(s->'targetSalesLineRefs')a(x) LOOP
    SELECT x->'treatmentChoice' INTO STRICT tc FROM jsonb_array_elements(receipt->'lineDecisions')a(x) WHERE x->'salesLineRef'=target;
    IF tc->>'kind'='SELECTED' THEN
     SELECT x INTO STRICT t FROM jsonb_array_elements(ps->'treatmentRules')a(x) WHERE x->'versionRef'=tc->'treatmentRuleVersionRef';
     IF m5dev.l_side(t) IS DISTINCT FROM s->>'authoritySide' THEN RAISE EXCEPTION 'A02_L_DISCOUNT_AUTHORITY';END IF;
    END IF;
   END LOOP;
  END LOOP;
  new_id:=dc->'receiptRef';
 ELSE IF NOT m5dev.l_unknown_choice(dc) THEN RAISE EXCEPTION 'A02_L_DISCOUNT_CHOICE';END IF;new_id:=dc->'evidenceRef';END IF;
 IF ids @> jsonb_build_array(new_id) THEN RAISE EXCEPTION 'A02_L_RECEIPT_ALIAS';END IF;
END $$;
CREATE FUNCTION m5dev.l_locked_pricing(d m5dev.draft_version,ci m5dev.c_draft_input,plan_ref uuid,decision timestamptz,receipt jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE pp m5dev.fixture_l_pricing_plan_version%ROWTYPE;p m5dev.fixture_l_seller_profile_version%ROWTYPE;c m5dev.fixture_l_catalog_version%ROWTYPE;dp m5dev.fixture_l_discount_plan_version%ROWTYPE;actual_now timestamptz;trs jsonb;prs jsonb;ps jsonb;BEGIN
 -- Genuine 04 source locks before 05 source locks; assert exact immutable
 -- earlier plan and previous evidence at the recorded decision.
 IF m5dev.c_locked_plan(d,ci.plan_id,decision) IS DISTINCT FROM ci.plan_snapshot THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_L_COMPOSITION_STALE';END IF;
 IF plan_ref IS NULL THEN RETURN NULL;END IF;
 SELECT * INTO STRICT pp FROM m5dev.fixture_l_pricing_plan_version WHERE id=plan_ref;
 SELECT * INTO STRICT p FROM m5dev.fixture_l_seller_profile_version WHERE profile_version_ref=pp.profile_version_ref FOR SHARE;
 SELECT * INTO STRICT c FROM m5dev.fixture_l_catalog_version WHERE id=pp.catalog_id FOR SHARE;
 PERFORM 1 FROM m5dev.fixture_l_treatment_rule_version WHERE id=ANY(c.treatment_rule_refs) ORDER BY id FOR SHARE;
 PERFORM 1 FROM m5dev.fixture_l_price_rule_version WHERE id=ANY(c.price_rule_refs) ORDER BY id FOR SHARE;
 SELECT * INTO STRICT dp FROM m5dev.fixture_l_discount_plan_version WHERE id=pp.discount_plan_id FOR SHARE;
 SELECT * INTO STRICT pp FROM m5dev.fixture_l_pricing_plan_version WHERE id=plan_ref FOR SHARE;
 actual_now:=clock_timestamp();
 -- Recheck P/C after **all** L locks. Earlier P or C may have expired while
 -- blocked on the later authoritative rule/catalog. The prior check validates
 -- recorded decision and a fresh actual clock >= this common actual_now.
 IF m5dev.c_locked_plan(d,ci.plan_id,decision) IS DISTINCT FROM ci.plan_snapshot THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_L_COMPOSITION_STALE';END IF;
 IF decision NOT BETWEEN transaction_timestamp() AND actual_now OR ci.kind<>'SELECT_PLAN' OR ci.plan_id IS DISTINCT FROM pp.composition_plan_id OR ci.input_snapshot#>>'{coverage,kind}'<>'EXPLICIT' OR p.profile_version_ref IS DISTINCT FROM d.seller_profile_ref OR p.seller_ref IS DISTINCT FROM d.seller_ref OR p.cost_basis_policy_version_ref IS DISTINCT FROM d.cost_basis_policy_ref OR c.profile_version_ref IS DISTINCT FROM p.profile_version_ref OR dp.profile_version_ref IS DISTINCT FROM p.profile_version_ref OR dp.catalog_id IS DISTINCT FROM c.id OR dp.composition_plan_id IS DISTINCT FROM ci.plan_id
 OR NOT p.is_current OR NOT c.is_current OR NOT dp.is_current OR NOT pp.is_current
 OR decision<p.valid_from OR decision>=p.valid_until OR actual_now<p.valid_from OR actual_now>=p.valid_until
 OR decision<c.valid_from OR decision>=c.valid_until OR actual_now<c.valid_from OR actual_now>=c.valid_until
 OR decision<dp.valid_from OR decision>=dp.valid_until OR actual_now<dp.valid_from OR actual_now>=dp.valid_until
 OR decision<pp.valid_from OR decision>=pp.valid_until OR actual_now<pp.valid_from OR actual_now>=pp.valid_until
 OR EXISTS(SELECT 1 FROM m5dev.fixture_l_treatment_rule_version WHERE id=ANY(c.treatment_rule_refs) AND (NOT is_current OR profile_version_ref<>p.profile_version_ref))
 OR EXISTS(SELECT 1 FROM m5dev.fixture_l_price_rule_version WHERE id=ANY(c.price_rule_refs) AND (NOT is_current OR profile_version_ref<>p.profile_version_ref))
 THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_L_PLAN_STALE';END IF;
 SELECT COALESCE(jsonb_agg(rule_snapshot ORDER BY id::text COLLATE "C"),'[]') INTO trs FROM m5dev.fixture_l_treatment_rule_version WHERE id=ANY(c.treatment_rule_refs);
 SELECT COALESCE(jsonb_agg(rule_snapshot ORDER BY id::text COLLATE "C"),'[]') INTO prs FROM m5dev.fixture_l_price_rule_version WHERE id=ANY(c.price_rule_refs);
 IF jsonb_array_length(trs)<>cardinality(c.treatment_rule_refs) OR jsonb_array_length(prs)<>cardinality(c.price_rule_refs) THEN RAISE EXCEPTION 'A02_L_CATALOG_SCOPE';END IF;
 ps:=jsonb_build_object('pricingPlanId',pp.id,'compositionPlanId',pp.composition_plan_id,'profileVersionRef',p.profile_version_ref,'catalogId',c.id,'discountPlanId',dp.id,'profile',m5dev.l_profile_snapshot(p),'treatmentRules',trs,'priceRules',prs,
 'catalog',jsonb_build_object('validFrom',m5dev.utc_text(c.valid_from),'validUntil',m5dev.utc_text(c.valid_until),'treatmentRuleVersionRefs',to_jsonb(c.treatment_rule_refs),'priceRuleVersionRefs',to_jsonb(c.price_rule_refs),'digest',c.catalog_digest),
 'discountPlan',jsonb_build_object('validFrom',m5dev.utc_text(dp.valid_from),'validUntil',m5dev.utc_text(dp.valid_until),'evidenceRef',dp.evidence_ref,'stages',dp.stages),
 'pricingPlan',jsonb_build_object('validFrom',m5dev.utc_text(pp.valid_from),'validUntil',m5dev.utc_text(pp.valid_until),'lineContexts',pp.line_contexts,'digest',pp.plan_digest));
 PERFORM m5dev.l_check_adoption(ps,receipt,decision,actual_now);RETURN ps;
END $$;
CREATE FUNCTION m5dev.l_materialized_input(d m5dev.draft_version,ci m5dev.c_draft_input,ps jsonb,receipt jsonb,actor uuid,at timestamptz,reason_text text) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb;ctx jsonb;tc jsonb;rc jsonb;dc jsonb;td jsonb;rd jsonb;discounts jsonb;predicates jsonb;lines jsonb:='[]';stamp text:=m5dev.utc_text(at);
BEGIN
 IF ci.input_snapshot IS NULL THEN RETURN NULL;END IF;
 IF ps IS NULL THEN
  RETURN jsonb_build_object('kind','A02_SALES_ARITHMETIC_ONLY_V1','composition',ci.input_snapshot,'profile',jsonb_build_object('kind','UNKNOWN','profileVersionRef',d.seller_profile_ref,'reason',reason_text,'evidenceRef',receipt->'profileUnknownEvidenceRef'),'treatmentRules','[]'::jsonb,'priceRules','[]'::jsonb,'lineDecisions','[]'::jsonb,'discounts',jsonb_build_object('kind','UNKNOWN','reason',reason_text,'evidenceRef',receipt->'discountUnknownEvidenceRef'));
 END IF;
 FOR v IN SELECT x FROM jsonb_array_elements(receipt->'lineDecisions')a(x) LOOP
  SELECT x INTO STRICT ctx FROM jsonb_array_elements(ps#>'{pricingPlan,lineContexts}')a(x) WHERE x->'salesLineRef'=v->'salesLineRef';tc:=v->'treatmentChoice';rc:=v->'ruleChoice';
  IF tc->>'kind'='SELECTED' THEN td:=tc||jsonb_build_object('salesLineRef',v->'salesLineRef','draftVersionRef',d.id,'confirmedBy',actor,'confirmedAt',stamp);
  ELSE td:=tc;END IF;
  IF rc->>'kind'='SELECTED' THEN
   SELECT jsonb_agg(jsonb_build_object('ruleVersionRef',x,'segment','UNRESTRICTED','category','UNRESTRICTED','brand','UNRESTRICTED') ORDER BY ord) INTO predicates FROM jsonb_array_elements(rc->'candidateRuleVersionRefs')WITH ORDINALITY a(x,ord);
   rd:=(rc-'ruleEvidenceRef')||jsonb_build_object('salesLineRef',v->'salesLineRef','draftVersionRef',d.id,'selectedBy',actor,'selectedAt',stamp,
   'eligibilitySnapshot',jsonb_build_object('sellerRef',d.seller_ref,'profileVersionRef',d.seller_profile_ref,'segment',ctx->'segment','category',ctx->'category','brand',ctx->'brand','saleQuantity',ctx->'saleQuantity','saleUnit',ctx->'saleUnit','checkedPredicates',predicates));
  ELSE rd:=rc;END IF;
  lines:=lines||jsonb_build_array(jsonb_build_object('salesLineRef',v->'salesLineRef','treatmentChoice',td,'ruleChoice',rd));
 END LOOP;
 dc:=receipt->'discountChoice';
 IF dc->>'kind'='SELECTED' THEN discounts:=(dc-'discountPlanVersionRef')||jsonb_build_object('kind','CONFIRMED','draftVersionRef',d.id,'profileVersionRef',d.seller_profile_ref,'confirmedBy',actor,'confirmedAt',stamp,'stages',ps#>'{discountPlan,stages}');
 ELSE discounts:=dc;END IF;
 RETURN jsonb_build_object('kind','A02_SALES_ARITHMETIC_ONLY_V1','composition',ci.input_snapshot,'profile',ps->'profile','treatmentRules',ps->'treatmentRules','priceRules',ps->'priceRules','lineDecisions',lines,'discounts',discounts);
END $$;

CREATE TABLE m5dev.l_draft_input(
 draft_id uuid PRIMARY KEY,costing_id uuid NOT NULL,kind text NOT NULL CHECK(kind IN('UNKNOWN','SELECT_PRICING')),pricing_plan_id uuid NULL REFERENCES m5dev.fixture_l_pricing_plan_version(id),
 plan_snapshot jsonb NULL CHECK(plan_snapshot IS NULL OR (jsonb_typeof(plan_snapshot)='object' AND octet_length(plan_snapshot::text)<=8388608)),
 adoption_receipt jsonb NOT NULL CHECK(jsonb_typeof(adoption_receipt)='object' AND octet_length(adoption_receipt::text)<=524288),
 actor_id uuid NOT NULL REFERENCES public.staff_user(id),created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),reason text NOT NULL CHECK(m5dev.reason_text(reason)),
 input_snapshot jsonb NULL CHECK(input_snapshot IS NULL OR (jsonb_typeof(input_snapshot)='object' AND octet_length(input_snapshot::text)<=8388608)),input_digest text NULL CHECK(input_digest IS NULL OR m5dev.digest_text(input_digest)),
 CHECK((input_snapshot IS NULL)=(input_digest IS NULL)),
 CHECK((kind='UNKNOWN' AND pricing_plan_id IS NULL AND plan_snapshot IS NULL) OR (kind='SELECT_PRICING' AND pricing_plan_id IS NOT NULL AND plan_snapshot IS NOT NULL AND input_snapshot IS NOT NULL)),
 UNIQUE(costing_id,draft_id),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.c_draft_input(costing_id,draft_id));
CREATE FUNCTION m5dev.l_guard_draft_input() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;ci m5dev.c_draft_input%ROWTYPE;ps jsonb;expected jsonb;receipt jsonb:=NEW.adoption_receipt;BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.draft_id AND costing_id=NEW.costing_id;
 SELECT * INTO STRICT ci FROM m5dev.c_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 PERFORM 1 FROM m5dev.costing_root WHERE id=NEW.costing_id FOR UPDATE;
 IF d.sales_profile IS DISTINCT FROM 'A02_L_V1' OR d.composition_profile IS DISTINCT FROM 'A02_C_V1' OR NEW.actor_id IS DISTINCT FROM d.created_by OR NEW.created_at IS DISTINCT FROM d.created_at OR EXISTS(SELECT 1 FROM m5dev.command_receipt WHERE result_draft_id=d.id) OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=d.costing_id AND ((d.no=1 AND r.version=1 AND r.current_draft_id=d.id) OR (d.no>1 AND r.version::bigint+1=d.effective_root_version AND r.current_draft_id=d.parent_draft_id))) THEN RAISE EXCEPTION 'A02_L_DRAFT_INTENT_CONFLICT';END IF;
 IF NEW.kind='UNKNOWN' THEN
  IF d.no=1 AND NEW.reason<>'NOT_SELECTED' THEN RAISE EXCEPTION 'A02_L_INITIAL_INTENT';END IF;
  IF NOT COALESCE(m5dev.a02_object(receipt,ARRAY['profileUnknownEvidenceRef','discountUnknownEvidenceRef']) AND m5dev.a02_uuid(receipt->'profileUnknownEvidenceRef') AND m5dev.a02_uuid(receipt->'discountUnknownEvidenceRef') AND receipt->'profileUnknownEvidenceRef'<>receipt->'discountUnknownEvidenceRef',false) THEN RAISE EXCEPTION 'A02_L_UNKNOWN_RECEIPT';END IF;
 ELSE IF d.no=1 THEN RAISE EXCEPTION 'A02_L_INITIAL_INTENT';END IF;END IF;
 ps:=m5dev.l_locked_pricing(d,ci,NEW.pricing_plan_id,NEW.created_at,receipt);
 IF NEW.plan_snapshot IS DISTINCT FROM ps THEN RAISE EXCEPTION 'A02_L_PLAN_SNAPSHOT';END IF;
 expected:=m5dev.l_materialized_input(d,ci,ps,receipt,NEW.actor_id,NEW.created_at,NEW.reason);
 IF NEW.input_snapshot IS DISTINCT FROM expected OR NEW.input_digest IS DISTINCT FROM (CASE WHEN expected IS NULL THEN NULL ELSE m5dev.c_digest(expected) END) THEN RAISE EXCEPTION 'A02_L_INPUT_SNAPSHOT';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER exact_l_draft_input BEFORE INSERT ON m5dev.l_draft_input FOR EACH ROW EXECUTE FUNCTION m5dev.l_guard_draft_input();

-- Exact immutable normalized draft provenance. Fixed owner projection only;
-- the restricted runtime cannot insert/update/delete these children.
CREATE TABLE m5dev.l_receipt_identity(draft_id uuid NOT NULL,costing_id uuid NOT NULL,receipt_ref uuid PRIMARY KEY,kind text NOT NULL,subject_ref uuid NULL,UNIQUE(draft_id,costing_id,receipt_ref),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.l_draft_input(costing_id,draft_id));
CREATE TABLE m5dev.l_pricing_identity(draft_id uuid PRIMARY KEY,costing_id uuid NOT NULL,profile_version_ref uuid NOT NULL REFERENCES m5dev.fixture_l_seller_profile_version(profile_version_ref),catalog_id uuid NOT NULL REFERENCES m5dev.fixture_l_catalog_version(id),pricing_plan_id uuid NOT NULL REFERENCES m5dev.fixture_l_pricing_plan_version(id),discount_plan_id uuid NOT NULL REFERENCES m5dev.fixture_l_discount_plan_version(id),plan_snapshot jsonb NOT NULL,FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.l_draft_input(costing_id,draft_id));
CREATE TABLE m5dev.l_line_decision(draft_id uuid NOT NULL,costing_id uuid NOT NULL,sales_line_ref uuid NOT NULL,treatment_receipt_ref uuid NOT NULL,rule_receipt_ref uuid NOT NULL,decision_snapshot jsonb NOT NULL,PRIMARY KEY(draft_id,sales_line_ref),UNIQUE(draft_id,costing_id,sales_line_ref),FOREIGN KEY(draft_id,costing_id,sales_line_ref) REFERENCES m5dev.c_sales_line_version(draft_id,costing_id,sales_line_ref),FOREIGN KEY(draft_id,costing_id,treatment_receipt_ref) REFERENCES m5dev.l_receipt_identity(draft_id,costing_id,receipt_ref),FOREIGN KEY(draft_id,costing_id,rule_receipt_ref) REFERENCES m5dev.l_receipt_identity(draft_id,costing_id,receipt_ref));
CREATE TABLE m5dev.l_candidate_rule(draft_id uuid NOT NULL,costing_id uuid NOT NULL,sales_line_ref uuid NOT NULL,rule_version_ref uuid NOT NULL REFERENCES m5dev.fixture_l_price_rule_version(id),ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 128),PRIMARY KEY(draft_id,sales_line_ref,rule_version_ref),UNIQUE(draft_id,sales_line_ref,ordinal),FOREIGN KEY(draft_id,costing_id,sales_line_ref) REFERENCES m5dev.l_line_decision(draft_id,costing_id,sales_line_ref));
CREATE TABLE m5dev.l_discount_selection(draft_id uuid PRIMARY KEY,costing_id uuid NOT NULL,receipt_ref uuid NOT NULL,selection_snapshot jsonb NOT NULL,FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.l_draft_input(costing_id,draft_id),FOREIGN KEY(draft_id,costing_id,receipt_ref) REFERENCES m5dev.l_receipt_identity(draft_id,costing_id,receipt_ref));
CREATE TABLE m5dev.l_discount_stage(draft_id uuid NOT NULL,costing_id uuid NOT NULL,discount_ref uuid NOT NULL,version_ref uuid NOT NULL,ordinal bigint NOT NULL CHECK(ordinal BETWEEN 0 AND 9007199254740991),stage_snapshot jsonb NOT NULL,PRIMARY KEY(draft_id,discount_ref),UNIQUE(draft_id,version_ref),UNIQUE(draft_id,costing_id,discount_ref,ordinal),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.l_draft_input(costing_id,draft_id));
CREATE TABLE m5dev.l_discount_target(draft_id uuid NOT NULL,costing_id uuid NOT NULL,discount_ref uuid NOT NULL,ordinal bigint NOT NULL,sales_line_ref uuid NOT NULL,amount jsonb NULL,PRIMARY KEY(draft_id,discount_ref,sales_line_ref),UNIQUE(draft_id,sales_line_ref,ordinal),UNIQUE(draft_id,costing_id,discount_ref,sales_line_ref,ordinal),FOREIGN KEY(draft_id,costing_id,discount_ref,ordinal) REFERENCES m5dev.l_discount_stage(draft_id,costing_id,discount_ref,ordinal),FOREIGN KEY(draft_id,costing_id,sales_line_ref) REFERENCES m5dev.l_line_decision(draft_id,costing_id,sales_line_ref));
CREATE FUNCTION m5dev.l_project_draft() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,m5dev AS $$
DECLARE rec jsonb:=NEW.adoption_receipt;i jsonb:=NEW.input_snapshot;ps jsonb:=NEW.plan_snapshot;v jsonb;d jsonb;a jsonb;dc jsonb;tc jsonb;rc jsonb;tr uuid;rr uuid;dr uuid;ord int;target jsonb;amount_pair jsonb;BEGIN
 IF NEW.kind='UNKNOWN' THEN
  INSERT INTO m5dev.l_receipt_identity VALUES(NEW.draft_id,NEW.costing_id,(rec->>'profileUnknownEvidenceRef')::uuid,'PROFILE_UNKNOWN',NULL),(NEW.draft_id,NEW.costing_id,(rec->>'discountUnknownEvidenceRef')::uuid,'DISCOUNT_UNKNOWN',NULL);
  RETURN NEW;
 END IF;
 INSERT INTO m5dev.l_receipt_identity VALUES(NEW.draft_id,NEW.costing_id,(rec->>'planAdoptionRef')::uuid,'PLAN_ADOPTION',NULL);
 INSERT INTO m5dev.l_pricing_identity VALUES(NEW.draft_id,NEW.costing_id,(ps->>'profileVersionRef')::uuid,(ps->>'catalogId')::uuid,NEW.pricing_plan_id,(ps->>'discountPlanId')::uuid,ps);
 FOR v IN SELECT x FROM jsonb_array_elements(i->'lineDecisions')a(x) LOOP
  tc:=v->'treatmentChoice';rc:=v->'ruleChoice';tr:=COALESCE(tc->>'receiptRef',tc->>'evidenceRef')::uuid;
  -- Selected treatment carries both receipt and original evidence; select
  -- generated receipt. Unknown carries own manager evidence only.
  rr:=COALESCE(rc->>'choiceVersionRef',rc->>'evidenceRef')::uuid;
  INSERT INTO m5dev.l_receipt_identity VALUES(NEW.draft_id,NEW.costing_id,tr,CASE tc->>'kind' WHEN 'SELECTED' THEN 'TREATMENT_CHOICE' ELSE 'TREATMENT_UNKNOWN' END,(v->>'salesLineRef')::uuid),
   (NEW.draft_id,NEW.costing_id,rr,CASE rc->>'kind' WHEN 'SELECTED' THEN 'RULE_CHOICE' ELSE 'RULE_UNKNOWN' END,(v->>'salesLineRef')::uuid);
  INSERT INTO m5dev.l_line_decision VALUES(NEW.draft_id,NEW.costing_id,(v->>'salesLineRef')::uuid,tr,rr,v);
  IF rc->>'kind'='SELECTED' THEN
   FOR a,ord IN SELECT x,n::int FROM jsonb_array_elements(rc->'candidateRuleVersionRefs')WITH ORDINALITY a(x,n) LOOP INSERT INTO m5dev.l_candidate_rule VALUES(NEW.draft_id,NEW.costing_id,(v->>'salesLineRef')::uuid,(a#>>'{}')::uuid,ord);END LOOP;
  END IF;
 END LOOP;
 dc:=i->'discounts';dr:=COALESCE(dc->>'receiptRef',dc->>'evidenceRef')::uuid;
 INSERT INTO m5dev.l_receipt_identity VALUES(NEW.draft_id,NEW.costing_id,dr,CASE dc->>'kind' WHEN 'CONFIRMED' THEN 'DISCOUNT_CHOICE' ELSE 'DISCOUNT_UNKNOWN' END,NULL);
 INSERT INTO m5dev.l_discount_selection VALUES(NEW.draft_id,NEW.costing_id,dr,dc);
 IF dc->>'kind'='CONFIRMED' THEN
  FOR v IN SELECT x FROM jsonb_array_elements(dc->'stages')a(x) LOOP
   INSERT INTO m5dev.l_discount_stage VALUES(NEW.draft_id,NEW.costing_id,(v->>'discountRef')::uuid,(v->>'versionRef')::uuid,(v->>'ordinal')::bigint,v);
   FOR target IN SELECT x FROM jsonb_array_elements(v->'targetSalesLineRefs')a(x) LOOP
    amount_pair:=NULL;
    IF v->>'method'='FIXED_ON_RUNNING_AUTHORITY' THEN SELECT x->'amount' INTO STRICT amount_pair FROM jsonb_array_elements(v->'allocations')a(x) WHERE x->'salesLineRef'=target;END IF;
    INSERT INTO m5dev.l_discount_target VALUES(NEW.draft_id,NEW.costing_id,(v->>'discountRef')::uuid,(v->>'ordinal')::bigint,(target#>>'{}')::uuid,amount_pair);
   END LOOP;
  END LOOP;
 END IF;
 RETURN NEW;END $$;
CREATE TRIGGER l_project_draft AFTER INSERT ON m5dev.l_draft_input FOR EACH ROW EXECUTE FUNCTION m5dev.l_project_draft();

CREATE FUNCTION m5dev.l_draft_projection_complete(ref uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE di m5dev.l_draft_input%ROWTYPE;i jsonb;receipt jsonb;ps jsonb;expected bigint;
BEGIN
 SELECT * INTO di FROM m5dev.l_draft_input WHERE draft_id=ref;IF NOT FOUND THEN RETURN false;END IF;
 i:=di.input_snapshot;receipt:=di.adoption_receipt;ps:=di.plan_snapshot;
 IF di.kind='UNKNOWN' THEN
  RETURN (SELECT count(*) FROM m5dev.l_receipt_identity WHERE draft_id=ref)=2
  AND EXISTS(SELECT 1 FROM m5dev.l_receipt_identity WHERE draft_id=ref AND kind='PROFILE_UNKNOWN' AND subject_ref IS NULL AND receipt_ref::text=receipt->>'profileUnknownEvidenceRef')
  AND EXISTS(SELECT 1 FROM m5dev.l_receipt_identity WHERE draft_id=ref AND kind='DISCOUNT_UNKNOWN' AND subject_ref IS NULL AND receipt_ref::text=receipt->>'discountUnknownEvidenceRef')
  AND NOT EXISTS(SELECT 1 FROM m5dev.l_pricing_identity WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.l_line_decision WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.l_candidate_rule WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.l_discount_selection WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.l_discount_stage WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.l_discount_target WHERE draft_id=ref);
 END IF;
 IF (SELECT count(*) FROM m5dev.l_receipt_identity WHERE draft_id=ref)<>2+2*jsonb_array_length(i->'lineDecisions')
 OR NOT EXISTS(SELECT 1 FROM m5dev.l_receipt_identity WHERE draft_id=ref AND kind='PLAN_ADOPTION' AND subject_ref IS NULL AND receipt_ref::text=receipt->>'planAdoptionRef')
 OR NOT EXISTS(SELECT 1 FROM m5dev.l_pricing_identity WHERE draft_id=ref AND profile_version_ref::text=ps->>'profileVersionRef' AND catalog_id::text=ps->>'catalogId' AND pricing_plan_id::text=ps->>'pricingPlanId' AND discount_plan_id::text=ps->>'discountPlanId' AND plan_snapshot=ps)
 OR (SELECT count(*) FROM m5dev.l_line_decision WHERE draft_id=ref)<>jsonb_array_length(i->'lineDecisions')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(i->'lineDecisions')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.l_line_decision q WHERE q.draft_id=ref AND q.sales_line_ref::text=x->>'salesLineRef' AND q.decision_snapshot=x AND q.treatment_receipt_ref::text=COALESCE(x#>>'{treatmentChoice,receiptRef}',x#>>'{treatmentChoice,evidenceRef}') AND q.rule_receipt_ref::text=COALESCE(x#>>'{ruleChoice,choiceVersionRef}',x#>>'{ruleChoice,evidenceRef}')))
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(i->'lineDecisions')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.l_receipt_identity q WHERE q.draft_id=ref AND q.subject_ref::text=x->>'salesLineRef' AND q.kind=CASE WHEN x#>>'{treatmentChoice,kind}'='SELECTED' THEN 'TREATMENT_CHOICE' ELSE 'TREATMENT_UNKNOWN' END AND q.receipt_ref::text=COALESCE(x#>>'{treatmentChoice,receiptRef}',x#>>'{treatmentChoice,evidenceRef}')))
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(i->'lineDecisions')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.l_receipt_identity q WHERE q.draft_id=ref AND q.subject_ref::text=x->>'salesLineRef' AND q.kind=CASE WHEN x#>>'{ruleChoice,kind}'='SELECTED' THEN 'RULE_CHOICE' ELSE 'RULE_UNKNOWN' END AND q.receipt_ref::text=COALESCE(x#>>'{ruleChoice,choiceVersionRef}',x#>>'{ruleChoice,evidenceRef}')))
 OR (SELECT count(*) FROM m5dev.l_candidate_rule WHERE draft_id=ref)<>(SELECT COALESCE(sum(jsonb_array_length(x#>'{ruleChoice,candidateRuleVersionRefs}')),0) FROM jsonb_array_elements(i->'lineDecisions')a(x) WHERE x#>>'{ruleChoice,kind}'='SELECTED')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(i->'lineDecisions')a(x) CROSS JOIN LATERAL jsonb_array_elements(COALESCE(x#>'{ruleChoice,candidateRuleVersionRefs}','[]'))WITH ORDINALITY b(y,n) WHERE NOT EXISTS(SELECT 1 FROM m5dev.l_candidate_rule q WHERE q.draft_id=ref AND q.sales_line_ref::text=x->>'salesLineRef' AND q.rule_version_ref::text=y#>>'{}' AND q.ordinal=n))
 OR NOT EXISTS(SELECT 1 FROM m5dev.l_discount_selection q WHERE q.draft_id=ref AND q.receipt_ref::text=COALESCE(i#>>'{discounts,receiptRef}',i#>>'{discounts,evidenceRef}') AND q.selection_snapshot=i->'discounts')
 OR NOT EXISTS(SELECT 1 FROM m5dev.l_receipt_identity q WHERE q.draft_id=ref AND q.kind=CASE WHEN i#>>'{discounts,kind}'='CONFIRMED' THEN 'DISCOUNT_CHOICE' ELSE 'DISCOUNT_UNKNOWN' END AND q.subject_ref IS NULL AND q.receipt_ref::text=COALESCE(i#>>'{discounts,receiptRef}',i#>>'{discounts,evidenceRef}'))
 THEN RETURN false;END IF;
 IF i#>>'{discounts,kind}'='UNKNOWN' THEN RETURN NOT EXISTS(SELECT 1 FROM m5dev.l_discount_stage WHERE draft_id=ref) AND NOT EXISTS(SELECT 1 FROM m5dev.l_discount_target WHERE draft_id=ref);END IF;
 RETURN (SELECT count(*) FROM m5dev.l_discount_stage WHERE draft_id=ref)=jsonb_array_length(i#>'{discounts,stages}')
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(i#>'{discounts,stages}')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.l_discount_stage q WHERE q.draft_id=ref AND q.discount_ref::text=x->>'discountRef' AND q.version_ref::text=x->>'versionRef' AND q.ordinal=(x->>'ordinal')::bigint AND q.stage_snapshot=x))
 AND (SELECT count(*) FROM m5dev.l_discount_target WHERE draft_id=ref)=(SELECT COALESCE(sum(jsonb_array_length(x->'targetSalesLineRefs')),0) FROM jsonb_array_elements(i#>'{discounts,stages}')a(x))
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(i#>'{discounts,stages}')a(x) CROSS JOIN LATERAL jsonb_array_elements(x->'targetSalesLineRefs')b(y) WHERE NOT EXISTS(SELECT 1 FROM m5dev.l_discount_target q WHERE q.draft_id=ref AND q.discount_ref::text=x->>'discountRef' AND q.sales_line_ref::text=y#>>'{}' AND q.ordinal=(x->>'ordinal')::bigint AND q.amount IS NOT DISTINCT FROM (SELECT z->'amount' FROM jsonb_array_elements(COALESCE(x->'allocations','[]'))c(z) WHERE z->'salesLineRef'=y)));
END $$;

CREATE TABLE m5dev.l_calculation_result(
 calculation_id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,algorithm_version text NOT NULL CHECK(algorithm_version='A02_SALES_ARITHMETIC_RATIONAL_V1'),input_digest text NOT NULL CHECK(m5dev.digest_text(input_digest)),
 input_snapshot jsonb NOT NULL CHECK(jsonb_typeof(input_snapshot)='object' AND octet_length(input_snapshot::text)<=8388608),result_snapshot jsonb NOT NULL CHECK(jsonb_typeof(result_snapshot)='object' AND octet_length(result_snapshot::text)<=8388608),
 state text NOT NULL CHECK(state IN('CALCULATED','INCOMPLETE')),pricing_plan_id uuid NULL REFERENCES m5dev.fixture_l_pricing_plan_version(id),
 UNIQUE(calculation_id,costing_id,draft_id),FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.c_calculation_result(calculation_id,costing_id,draft_id),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.l_draft_input(costing_id,draft_id));
CREATE FUNCTION m5dev.l_guard_calculation_result() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE c m5dev.calculation_version%ROWTYPE;d m5dev.draft_version%ROWTYPE;ci m5dev.c_draft_input%ROWTYPE;di m5dev.l_draft_input%ROWTYPE;cr m5dev.c_calculation_result%ROWTYPE;expected jsonb;ps jsonb;BEGIN
 SELECT * INTO STRICT c FROM m5dev.calculation_version WHERE id=NEW.calculation_id AND costing_id=NEW.costing_id AND draft_id=NEW.draft_id;
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=c.draft_id AND costing_id=c.costing_id;
 SELECT * INTO STRICT ci FROM m5dev.c_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 SELECT * INTO STRICT di FROM m5dev.l_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 SELECT * INTO STRICT cr FROM m5dev.c_calculation_result WHERE calculation_id=c.id AND costing_id=c.costing_id AND draft_id=c.draft_id;
 PERFORM 1 FROM m5dev.costing_root WHERE id=c.costing_id FOR UPDATE;
 IF c.sales_profile IS DISTINCT FROM 'A02_L_V1' OR d.sales_profile IS DISTINCT FROM 'A02_L_V1' OR di.input_snapshot IS NULL OR NEW.pricing_plan_id IS DISTINCT FROM di.pricing_plan_id OR NEW.input_snapshot IS DISTINCT FROM di.input_snapshot OR NEW.input_digest IS DISTINCT FROM di.input_digest OR NEW.input_snapshot->'composition' IS DISTINCT FROM ci.input_snapshot OR cr.input_snapshot IS DISTINCT FROM ci.input_snapshot OR NOT m5dev.c_calc_projection_complete(c.id) OR NOT m5dev.l_draft_projection_complete(d.id) OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=c.costing_id AND r.version::bigint+1=c.root_generation AND r.current_draft_id=d.id) THEN RAISE EXCEPTION 'A02_L_CALCULATION_LINK';END IF;
 ps:=m5dev.l_locked_pricing(d,ci,di.pricing_plan_id,c.created_at,di.adoption_receipt);
 IF ps IS DISTINCT FROM di.plan_snapshot THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_L_PLAN_STALE';END IF;
 expected:=m5dev.l_expected_sales(NEW.input_snapshot,cr.result_snapshot);
 IF NEW.result_snapshot IS DISTINCT FROM expected OR NEW.state IS DISTINCT FROM expected->>'state' THEN RAISE EXCEPTION 'A02_L_RESULT_MISMATCH';END IF;RETURN NEW;
END $$;
CREATE TRIGGER exact_l_calculation_result BEFORE INSERT ON m5dev.l_calculation_result FOR EACH ROW EXECUTE FUNCTION m5dev.l_guard_calculation_result();
CREATE TABLE m5dev.l_calculation_line(calculation_id uuid NOT NULL,costing_id uuid NOT NULL,draft_id uuid NOT NULL,sales_line_ref uuid NOT NULL,line_snapshot jsonb NOT NULL,PRIMARY KEY(calculation_id,sales_line_ref),UNIQUE(calculation_id,costing_id,draft_id,sales_line_ref),FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.l_calculation_result(calculation_id,costing_id,draft_id),FOREIGN KEY(draft_id,costing_id,sales_line_ref) REFERENCES m5dev.c_sales_line_version(draft_id,costing_id,sales_line_ref));
CREATE TABLE m5dev.l_calculation_discount_trace(calculation_id uuid NOT NULL,costing_id uuid NOT NULL,draft_id uuid NOT NULL,sales_line_ref uuid NOT NULL,discount_ref uuid NOT NULL,ordinal bigint NOT NULL,trace_snapshot jsonb NOT NULL,PRIMARY KEY(calculation_id,sales_line_ref,discount_ref),UNIQUE(calculation_id,sales_line_ref,ordinal),FOREIGN KEY(calculation_id,costing_id,draft_id,sales_line_ref) REFERENCES m5dev.l_calculation_line(calculation_id,costing_id,draft_id,sales_line_ref),FOREIGN KEY(draft_id,costing_id,discount_ref,sales_line_ref,ordinal) REFERENCES m5dev.l_discount_target(draft_id,costing_id,discount_ref,sales_line_ref,ordinal));
CREATE TABLE m5dev.l_calculation_scope(calculation_id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,scope_snapshot jsonb NOT NULL,FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.l_calculation_result(calculation_id,costing_id,draft_id));
CREATE TABLE m5dev.l_calculation_view(calculation_id uuid NOT NULL,costing_id uuid NOT NULL,draft_id uuid NOT NULL,kind text NOT NULL CHECK(kind IN('SECTION','GROUP','PROJECTION')),view_ref uuid NOT NULL,view_snapshot jsonb NOT NULL,PRIMARY KEY(calculation_id,kind,view_ref),FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.l_calculation_result(calculation_id,costing_id,draft_id),FOREIGN KEY(draft_id,costing_id,kind,view_ref) REFERENCES m5dev.c_view_version(draft_id,costing_id,kind,view_ref));
CREATE TABLE m5dev.l_calculation_treatment_breakdown(calculation_id uuid NOT NULL,costing_id uuid NOT NULL,draft_id uuid NOT NULL,kind text NOT NULL CHECK(kind IN('WHOLE','SECTION','GROUP','PROJECTION')),view_ref uuid NOT NULL,treatment_rule_version_ref uuid NOT NULL REFERENCES m5dev.fixture_l_treatment_rule_version(id),breakdown_snapshot jsonb NOT NULL,PRIMARY KEY(calculation_id,kind,view_ref,treatment_rule_version_ref),FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.l_calculation_result(calculation_id,costing_id,draft_id));
CREATE FUNCTION m5dev.l_project_calculation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,m5dev AS $$
DECLARE rs jsonb:=NEW.result_snapshot;v jsonb;d jsonb;b jsonb;k text;key text;vref uuid;BEGIN
 FOR v IN SELECT x FROM jsonb_array_elements(rs->'lines')a(x) LOOP
  INSERT INTO m5dev.l_calculation_line VALUES(NEW.calculation_id,NEW.costing_id,NEW.draft_id,(v->>'salesLineRef')::uuid,v);
  IF v->>'state'='CALCULATED' THEN
   FOR d IN SELECT x FROM jsonb_array_elements(v#>'{pricing,discountStages}')a(x) LOOP
    INSERT INTO m5dev.l_calculation_discount_trace VALUES(NEW.calculation_id,NEW.costing_id,NEW.draft_id,(v->>'salesLineRef')::uuid,(d->>'discountRef')::uuid,(d->>'ordinal')::bigint,d);
   END LOOP;
  END IF;
 END LOOP;
 INSERT INTO m5dev.l_calculation_scope VALUES(NEW.calculation_id,NEW.costing_id,NEW.draft_id,rs->'scope');
 FOR b IN SELECT x FROM jsonb_array_elements(CASE WHEN jsonb_typeof(rs#>'{scope,treatmentBreakdown}')='array' THEN rs#>'{scope,treatmentBreakdown}' ELSE '[]' END)a(x) LOOP
  INSERT INTO m5dev.l_calculation_treatment_breakdown VALUES(NEW.calculation_id,NEW.costing_id,NEW.draft_id,'WHOLE',NEW.calculation_id,(b->>'treatmentRuleVersionRef')::uuid,b);
 END LOOP;
 FOR k,key IN VALUES('SECTION','sections'),('GROUP','quoteGroups'),('PROJECTION','projections') LOOP
  FOR v IN SELECT x FROM jsonb_array_elements(rs->key)a(x) LOOP
   vref:=(v->>CASE k WHEN 'SECTION' THEN 'sectionRef' WHEN 'GROUP' THEN 'quoteGroupRef' ELSE 'projectionRef' END)::uuid;
   INSERT INTO m5dev.l_calculation_view VALUES(NEW.calculation_id,NEW.costing_id,NEW.draft_id,k,vref,v);
   FOR b IN SELECT x FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v->'treatmentBreakdown')='array' THEN v->'treatmentBreakdown' ELSE '[]' END)a(x) LOOP
    INSERT INTO m5dev.l_calculation_treatment_breakdown VALUES(NEW.calculation_id,NEW.costing_id,NEW.draft_id,k,vref,(b->>'treatmentRuleVersionRef')::uuid,b);
   END LOOP;
  END LOOP;
 END LOOP;RETURN NEW;
END $$;
CREATE TRIGGER l_project_calculation AFTER INSERT ON m5dev.l_calculation_result FOR EACH ROW EXECUTE FUNCTION m5dev.l_project_calculation();
CREATE FUNCTION m5dev.l_calc_projection_complete(ref uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE r m5dev.l_calculation_result%ROWTYPE;rs jsonb;v jsonb;view_rows jsonb:='[]';expected_breakdowns bigint;BEGIN
 SELECT * INTO r FROM m5dev.l_calculation_result WHERE calculation_id=ref;IF NOT FOUND THEN RETURN false;END IF;rs:=r.result_snapshot;
 IF (SELECT count(*) FROM m5dev.l_calculation_line WHERE calculation_id=ref)<>jsonb_array_length(rs->'lines')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(rs->'lines')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.l_calculation_line q WHERE q.calculation_id=ref AND q.sales_line_ref::text=x->>'salesLineRef' AND q.line_snapshot=x))
 OR (SELECT count(*) FROM m5dev.l_calculation_discount_trace WHERE calculation_id=ref)<>(SELECT COALESCE(sum(jsonb_array_length(x#>'{pricing,discountStages}')),0) FROM jsonb_array_elements(rs->'lines')a(x) WHERE x->>'state'='CALCULATED')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(rs->'lines')a(x) CROSS JOIN LATERAL jsonb_array_elements(COALESCE(x#>'{pricing,discountStages}','[]'))b(y) WHERE NOT EXISTS(SELECT 1 FROM m5dev.l_calculation_discount_trace q WHERE q.calculation_id=ref AND q.sales_line_ref::text=x->>'salesLineRef' AND q.discount_ref::text=y->>'discountRef' AND q.ordinal=(y->>'ordinal')::bigint AND q.trace_snapshot=y))
 OR NOT EXISTS(SELECT 1 FROM m5dev.l_calculation_scope q WHERE q.calculation_id=ref AND q.scope_snapshot=rs->'scope') THEN RETURN false;END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('kind',kind,'ref',vref,'snapshot',x)),'[]') INTO view_rows FROM (
  SELECT 'SECTION' kind,x->>'sectionRef' vref,x FROM jsonb_array_elements(rs->'sections')a(x)
  UNION ALL SELECT 'GROUP',x->>'quoteGroupRef',x FROM jsonb_array_elements(rs->'quoteGroups')a(x)
  UNION ALL SELECT 'PROJECTION',x->>'projectionRef',x FROM jsonb_array_elements(rs->'projections')a(x))v;
 IF (SELECT count(*) FROM m5dev.l_calculation_view WHERE calculation_id=ref)<>jsonb_array_length(view_rows)
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(view_rows)a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.l_calculation_view q WHERE q.calculation_id=ref AND q.kind=x->>'kind' AND q.view_ref::text=x->>'ref' AND q.view_snapshot=x->'snapshot')) THEN RETURN false;END IF;
 view_rows:=view_rows||jsonb_build_array(jsonb_build_object('kind','WHOLE','ref',ref,'snapshot',rs->'scope'));
 SELECT COALESCE(sum(CASE WHEN jsonb_typeof(x#>'{snapshot,treatmentBreakdown}')='array' THEN jsonb_array_length(x#>'{snapshot,treatmentBreakdown}') ELSE 0 END),0) INTO expected_breakdowns FROM jsonb_array_elements(view_rows)a(x);
 RETURN (SELECT count(*) FROM m5dev.l_calculation_treatment_breakdown WHERE calculation_id=ref)=expected_breakdowns
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(view_rows)a(x) CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(x#>'{snapshot,treatmentBreakdown}')='array' THEN x#>'{snapshot,treatmentBreakdown}' ELSE '[]' END)b(y) WHERE NOT EXISTS(SELECT 1 FROM m5dev.l_calculation_treatment_breakdown q WHERE q.calculation_id=r.calculation_id AND q.kind=x->>'kind' AND q.view_ref::text=x->>'ref' AND q.treatment_rule_version_ref::text=y->>'treatmentRuleVersionRef' AND q.breakdown_snapshot=y));
END $$;

-- Same root generation and common receipt; no standalone L ledger or
-- successful historical append. Final C/P/L authority check before sealing.
CREATE FUNCTION m5dev.l_guard_root() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.current_draft_id IS DISTINCT FROM OLD.current_draft_id AND NOT m5dev.l_draft_projection_complete(NEW.current_draft_id) THEN RAISE EXCEPTION 'A02_L_DRAFT_INTENT_REQUIRED';END IF;
 IF TG_OP='UPDATE' AND NEW.current_draft_id=OLD.current_draft_id AND NOT m5dev.l_calc_projection_complete(NEW.current_calculation_id) THEN RAISE EXCEPTION 'A02_L_CALCULATION_REQUIRED';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER l_root_complete BEFORE UPDATE ON m5dev.costing_root FOR EACH ROW EXECUTE FUNCTION m5dev.l_guard_root();
CREATE FUNCTION m5dev.l_guard_draft_command() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;ci m5dev.c_draft_input%ROWTYPE;di m5dev.l_draft_input%ROWTYPE;BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.result_draft_id AND costing_id=NEW.result_id;
 SELECT * INTO STRICT ci FROM m5dev.c_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 SELECT * INTO STRICT di FROM m5dev.l_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 IF NOT m5dev.l_draft_projection_complete(d.id) THEN RAISE EXCEPTION 'A02_L_DRAFT_INTENT_REQUIRED';END IF;
 IF m5dev.l_locked_pricing(d,ci,di.pricing_plan_id,NEW.created_at,di.adoption_receipt) IS DISTINCT FROM di.plan_snapshot THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_L_PLAN_STALE';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER l_draft_command_seal BEFORE INSERT ON m5dev.command_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.l_guard_draft_command();
CREATE FUNCTION m5dev.l_guard_calc_command() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;ci m5dev.c_draft_input%ROWTYPE;di m5dev.l_draft_input%ROWTYPE;BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.result_draft_id AND costing_id=NEW.result_id;
 SELECT * INTO STRICT ci FROM m5dev.c_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 SELECT * INTO STRICT di FROM m5dev.l_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 IF NOT m5dev.l_calc_projection_complete(NEW.result_calculation_id) OR NOT m5dev.l_draft_projection_complete(d.id) THEN RAISE EXCEPTION 'A02_L_CALCULATION_REQUIRED';END IF;
 IF m5dev.l_locked_pricing(d,ci,di.pricing_plan_id,NEW.created_at,di.adoption_receipt) IS DISTINCT FROM di.plan_snapshot THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_L_PLAN_STALE';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER l_calc_command_seal BEFORE INSERT ON m5dev.calculation_command_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.l_guard_calc_command();
CREATE FUNCTION m5dev.l_complete_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN IF NEW.sales_profile='A02_L_V1' AND NOT m5dev.l_draft_projection_complete(NEW.id) THEN RAISE EXCEPTION 'A02_L_DRAFT_INTENT_REQUIRED';END IF;RETURN NULL;END $$;
CREATE CONSTRAINT TRIGGER l_complete_draft AFTER INSERT ON m5dev.draft_version DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m5dev.l_complete_draft();

CREATE FUNCTION m5dev.audit_l_valid(p_actor_kind text,p_actor uuid,p_operator text,p_action text,p_entity text,p_entity_id uuid,p_outcome text,p_reason text,p_changes jsonb,p_source_hash bytea) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE k text;v bigint;n bigint;ok bigint;missing bigint;BEGIN
 IF NOT COALESCE(p_action='m5.costing.sales.calculated' AND p_actor_kind='STAFF' AND p_actor IS NOT NULL AND p_operator IS NULL AND p_source_hash IS NULL AND jsonb_typeof(p_changes)='object',false) THEN RETURN false;END IF;
 IF p_outcome='DENIED' THEN RETURN COALESCE(p_entity IS NULL AND p_entity_id IS NULL AND p_changes='{}'::jsonb AND p_reason IN('AUTH_REQUIRED','FORBIDDEN','PASSWORD_CHANGE_REQUIRED','NOT_FOUND','VALIDATION_ERROR','VERSION_CONFLICT','IDEMPOTENCY_KEY_REUSED','INVALID_STATE_TRANSITION','DEPENDENCY_UNAVAILABLE'),false);END IF;
 IF NOT COALESCE(p_outcome='SUCCESS' AND p_reason='SALES_ARITHMETIC_CALCULATED' AND p_entity='Costing' AND p_entity_id IS NOT NULL AND m5dev.a02_object(p_changes,ARRAY['inquiryId','draftVersionId','calculationVersionId','version','salesLineCount','calculatedCount','incompleteCount','coverageState','state']) AND p_changes->'state' IN('"CALCULATED"'::jsonb,'"INCOMPLETE"'::jsonb) AND p_changes->'coverageState' IN('"VALIDATED"'::jsonb,'"UNKNOWN"'::jsonb),false) THEN RETURN false;END IF;
 FOREACH k IN ARRAY ARRAY['inquiryId','draftVersionId','calculationVersionId'] LOOP IF NOT m5dev.a02_uuid(p_changes->k) THEN RETURN false;END IF;END LOOP;
 FOREACH k IN ARRAY ARRAY['version','salesLineCount','calculatedCount','incompleteCount'] LOOP IF NOT COALESCE(jsonb_typeof(p_changes->k)='number' AND (p_changes->>k) ~ '^(0|[1-9][0-9]{0,9})$',false) THEN RETURN false;END IF;END LOOP;
 v:=(p_changes->>'version')::bigint;n:=(p_changes->>'salesLineCount')::bigint;ok:=(p_changes->>'calculatedCount')::bigint;missing:=(p_changes->>'incompleteCount')::bigint;
 RETURN COALESCE(v BETWEEN 2 AND 2147483647 AND n BETWEEN 0 AND 32 AND ok BETWEEN 0 AND n AND missing BETWEEN 0 AND n AND ok+missing=n
 AND ((p_changes->>'coverageState'='VALIDATED' AND n>=1) OR (p_changes->>'coverageState'='UNKNOWN' AND n=0 AND p_changes->>'state'='INCOMPLETE'))
 AND (p_changes->>'state'<>'CALCULATED' OR (p_changes->>'coverageState'='VALIDATED' AND missing=0)),false);
END $$;
DO $audit$ DECLARE c text;old_expr text;BEGIN
 FOREACH c IN ARRAY ARRAY['audit_event_entity_type_check','audit_event_registry_check'] LOOP
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT old_expr FROM pg_constraint WHERE conrelid='public.audit_event'::regclass AND conname=c;
 EXECUTE format('ALTER TABLE public.audit_event DROP CONSTRAINT %I',c);
 EXECUTE format('ALTER TABLE public.audit_event ADD CONSTRAINT %I CHECK(CASE WHEN action=''m5.costing.sales.calculated'' THEN COALESCE(m5dev.audit_l_valid(actor_kind,actor_user_id,operator_label,action,entity_type,entity_id,outcome,reason_code,changes,source_hash),false) ELSE (%s) END)',c,old_expr);
 END LOOP;
END $audit$;
CREATE FUNCTION m5dev.l_calc_audit_changes(c m5dev.calculation_version,r m5dev.costing_root) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT jsonb_build_object('inquiryId',r.inquiry_id,'draftVersionId',c.draft_id,'calculationVersionId',c.id,'version',c.root_generation,
 'salesLineCount',(SELECT count(*) FROM m5dev.l_calculation_line WHERE calculation_id=c.id),
 'calculatedCount',(SELECT count(*) FROM m5dev.l_calculation_line WHERE calculation_id=c.id AND line_snapshot->>'state'='CALCULATED'),
 'incompleteCount',(SELECT count(*) FROM m5dev.l_calculation_line WHERE calculation_id=c.id AND line_snapshot->>'state'='INCOMPLETE'),
 'coverageState',cr.result_snapshot#>'{compositionResult,coverageState}','state',cr.state)
 FROM m5dev.l_calculation_result cr WHERE cr.calculation_id=c.id
$$;
CREATE UNIQUE INDEX l_success_calc_once ON public.audit_event((changes->>'calculationVersionId')) WHERE outcome='SUCCESS' AND action='m5.costing.sales.calculated';
CREATE FUNCTION m5dev.l_guard_success_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN
 IF NEW.action IN('m5.costing.calculated','m5.costing.composition.calculated') THEN
  IF EXISTS(SELECT 1 FROM m5dev.calculation_version WHERE sales_profile='A02_L_V1' AND id::text=NEW.changes->>'calculationVersionId') THEN RAISE EXCEPTION 'A02_L_WRONG_AUDIT_ACTION';END IF;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM m5dev.calculation_version c JOIN m5dev.costing_root r ON r.id=c.costing_id JOIN m5dev.calculation_command_receipt q ON q.result_calculation_id=c.id JOIN m5dev.l_calculation_result cr ON cr.calculation_id=c.id
  WHERE c.sales_profile='A02_L_V1' AND r.current_draft_id=c.draft_id AND r.current_calculation_id=c.id AND r.version=c.root_generation AND NEW.actor_kind='STAFF' AND NEW.actor_user_id=c.created_by AND NEW.entity_type='Costing' AND NEW.entity_id=r.id AND NEW.changes=m5dev.l_calc_audit_changes(c,r)) THEN RAISE EXCEPTION 'A02_L_AUDIT_CONFLICT';END IF;
 END IF;RETURN NEW;END $$;
CREATE TRIGGER l_exact_success_audit BEFORE INSERT ON public.audit_event FOR EACH ROW WHEN(NEW.outcome='SUCCESS' AND NEW.action IN('m5.costing.calculated','m5.costing.composition.calculated','m5.costing.sales.calculated')) EXECUTE FUNCTION m5dev.l_guard_success_audit();
CREATE OR REPLACE FUNCTION m5dev.a02_guard_complete_calc() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=NEW.costing_id AND r.version=NEW.root_generation AND r.current_draft_id=NEW.draft_id AND r.current_calculation_id=NEW.id)
 OR NOT EXISTS(SELECT 1 FROM m5dev.calculation_scope s WHERE s.calculation_id=NEW.id AND s.scope_snapshot=m5dev.a02_scope_expected(NEW.id))
 OR NOT EXISTS(SELECT 1 FROM m5dev.calculation_command_receipt q WHERE q.result_calculation_id=NEW.id)
 THEN RAISE EXCEPTION 'A02_CALCULATION_INCOMPLETE';END IF;
 IF NEW.sales_profile='A02_L_V1' THEN
  IF NOT m5dev.c_calc_projection_complete(NEW.id) OR NOT m5dev.l_calc_projection_complete(NEW.id)
  OR (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action='m5.costing.sales.calculated' AND a.reason_code='SALES_ARITHMETIC_CALCULATED' AND a.changes=m5dev.l_calc_audit_changes(NEW,r))<>1 THEN RAISE EXCEPTION 'A02_L_CALCULATION_INCOMPLETE';END IF;
 ELSIF NEW.composition_profile='A02_C_V1' THEN
  IF NOT m5dev.c_calc_projection_complete(NEW.id)
  OR (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action='m5.costing.composition.calculated' AND a.reason_code='COST_COMPOSITION_CALCULATED' AND a.changes=m5dev.c_calc_audit_changes(NEW,r))<>1 THEN RAISE EXCEPTION 'A02_C_CALCULATION_INCOMPLETE';END IF;
 ELSE
  IF (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action='m5.costing.calculated' AND a.reason_code='PROCUREMENT_CALCULATED' AND a.changes=m5dev.a02_calc_audit_changes(NEW,r))<>1 THEN RAISE EXCEPTION 'A02_CALCULATION_INCOMPLETE';END IF;
 END IF;RETURN NULL;
END $$;

DO $grants$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['fixture_l_seller_profile_version','fixture_l_treatment_rule_version','fixture_l_price_rule_version','fixture_l_catalog_version','fixture_l_discount_plan_version','fixture_l_pricing_plan_version'] LOOP
 EXECUTE format('CREATE TRIGGER fixture_raw_immutable BEFORE UPDATE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.l_fixture_mutation_guard()',t);
 EXECUTE format('CREATE TRIGGER fixture_no_delete BEFORE DELETE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('CREATE TRIGGER fixture_no_truncate BEFORE TRUNCATE ON m5dev.%I FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT SELECT ON m5dev.%I TO stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT INSERT,UPDATE(is_current) ON m5dev.%I TO m5dev_fixture',t);
 IF t='fixture_l_seller_profile_version' THEN
  EXECUTE format('GRANT UPDATE(profile_version_ref) ON m5dev.%I TO stdu_runtime',t);
 ELSE EXECUTE format('GRANT UPDATE(id) ON m5dev.%I TO stdu_runtime',t);END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['l_draft_input','l_receipt_identity','l_pricing_identity','l_line_decision','l_candidate_rule','l_discount_selection','l_discount_stage','l_discount_target','l_calculation_result','l_calculation_line','l_calculation_discount_trace','l_calculation_scope','l_calculation_view','l_calculation_treatment_breakdown'] LOOP
 EXECUTE format('CREATE TRIGGER history_immutable BEFORE UPDATE OR DELETE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('CREATE TRIGGER history_no_truncate BEFORE TRUNCATE ON m5dev.%I FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT SELECT ON m5dev.%I TO stdu_runtime',t);
 END LOOP;
END $grants$;
GRANT INSERT ON m5dev.l_draft_input,m5dev.l_calculation_result TO stdu_runtime;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA m5dev FROM PUBLIC;
-- Explicitly granted pure helpers needed by restricted fixture validators.
GRANT EXECUTE ON FUNCTION m5dev.l_op(jsonb,jsonb,text),m5dev.c_pair(numeric,numeric),m5dev.a02_pair_cmp(jsonb,jsonb),m5dev.l_rule_common(jsonb,m5dev.fixture_l_seller_profile_version,uuid,timestamptz,timestamptz),m5dev.l_ordered_uuid_array(uuid[]),m5dev.l_na(jsonb) TO m5dev_fixture;
GRANT EXECUTE ON FUNCTION m5dev.l_op(jsonb,jsonb,text),m5dev.l_side(jsonb),m5dev.l_nearest(jsonb,text),m5dev.l_fixed(numeric,integer),m5dev.l_money(numeric,numeric,numeric,integer),m5dev.l_price_line(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb),m5dev.l_sum_money(jsonb,integer),m5dev.l_aggregate(jsonb,jsonb,jsonb,integer),m5dev.l_expected_sales(jsonb,jsonb),m5dev.l_profile_snapshot(m5dev.fixture_l_seller_profile_version),m5dev.l_rule_valid(jsonb,timestamptz),m5dev.l_candidate_refs(jsonb,jsonb,jsonb,timestamptz),m5dev.l_unknown_choice(jsonb),m5dev.l_check_adoption(jsonb,jsonb,timestamptz,timestamptz),m5dev.l_locked_pricing(m5dev.draft_version,m5dev.c_draft_input,uuid,timestamptz,jsonb),m5dev.l_materialized_input(m5dev.draft_version,m5dev.c_draft_input,jsonb,jsonb,uuid,timestamptz,text),m5dev.l_draft_projection_complete(uuid),m5dev.l_calc_projection_complete(uuid),m5dev.audit_l_valid(text,uuid,text,text,text,uuid,text,text,jsonb,bytea),m5dev.l_calc_audit_changes(m5dev.calculation_version,m5dev.costing_root) TO stdu_runtime;
