BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ageful_migration_target) <> 1 OR NOT EXISTS (
    SELECT 1 FROM public.ageful_migration_target WHERE project_ref = 'ufawaiddntqqbjhycbxn'
  ) THEN RAISE EXCEPTION 'Wrong project'; END IF;
END $$;

ALTER TABLE public.customers ADD COLUMN archived_at timestamptz, ADD COLUMN archive_operation uuid UNIQUE;
ALTER TABLE public.customers ADD CONSTRAINT customer_archive_consistent CHECK
  ((archived_at IS NULL) = (archive_operation IS NULL));

CREATE FUNCTION public.guard_customer_archive() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.archived_at IS NOT NULL THEN RAISE EXCEPTION '保管済みの顧客情報は閲覧のみです。'; END IF;
  IF (NEW.archived_at IS DISTINCT FROM OLD.archived_at OR NEW.archive_operation IS DISTINCT FROM OLD.archive_operation)
    AND current_setting('ageful.reviewed_customer_archive', true) IS DISTINCT FROM OLD.id::text THEN
    RAISE EXCEPTION '顧客の保管は確認画面から行ってください。';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_archive_guard BEFORE UPDATE ON public.customers FOR EACH ROW EXECUTE FUNCTION public.guard_customer_archive();
REVOKE ALL ON FUNCTION public.guard_customer_archive() FROM PUBLIC, anon, authenticated;

-- Serialize a new customer assignment with archiving. Existing historic references
-- can still be read and existing records can be corrected without changing the recipient.
CREATE FUNCTION public.reject_archived_customer_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE col text; current_id bigint; previous_id bigint; archived timestamptz;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    current_id := (to_jsonb(NEW)->>col)::bigint;
    previous_id := CASE WHEN TG_OP = 'UPDATE' THEN (to_jsonb(OLD)->>col)::bigint END;
    IF current_id IS NULL OR current_id IS NOT DISTINCT FROM previous_id THEN CONTINUE; END IF;
    SELECT archived_at INTO archived FROM public.customers WHERE id=current_id FOR SHARE;
    IF archived IS NOT NULL THEN RAISE EXCEPTION '保管済みの顧客は新しい紐付けに使えません。'; END IF;
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.reject_archived_customer_assignment() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER archived_customer_assignment BEFORE INSERT OR UPDATE OF customer_id ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.reject_archived_customer_assignment('customer_id');
CREATE TRIGGER archived_customer_assignment BEFORE INSERT OR UPDATE OF candidate_customer_id, converted_customer_id ON public.prospects
  FOR EACH ROW EXECUTE FUNCTION public.reject_archived_customer_assignment('candidate_customer_id','converted_customer_id');
CREATE TRIGGER archived_customer_assignment BEFORE INSERT OR UPDATE OF default_recipient_customer_id ON public.billing_recipient_plans
  FOR EACH ROW EXECUTE FUNCTION public.reject_archived_customer_assignment('default_recipient_customer_id');
CREATE TRIGGER archived_customer_assignment BEFORE INSERT OR UPDATE OF recipient_customer_id ON public.billing_units
  FOR EACH ROW EXECUTE FUNCTION public.reject_archived_customer_assignment('recipient_customer_id');
CREATE TRIGGER archived_customer_assignment BEFORE INSERT OR UPDATE OF recipient_customer_id ON public.billing_recipient_plan_overrides
  FOR EACH ROW EXECUTE FUNCTION public.reject_archived_customer_assignment('recipient_customer_id');
CREATE TRIGGER archived_customer_assignment BEFORE INSERT OR UPDATE OF customer_id ON public.attachments
  FOR EACH ROW EXECUTE FUNCTION public.reject_archived_customer_assignment('customer_id');

CREATE FUNCTION public.archive_review_details(p_customer bigint, p_project bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE details jsonb;
BEGIN
  PERFORM public.assert_billing_runtime_access();
  IF (p_customer IS NULL) = (p_project IS NULL) THEN RAISE EXCEPTION '確認する対象を選んでください。'; END IF;
  WITH entries(category, label) AS (
    SELECT 'projects', concat(coalesce(nullif(plant_name,''),project_name), ' ／ ID ',id,
      CASE WHEN archived_at IS NOT NULL THEN '（保管済み）' ELSE '' END)
      FROM public.projects WHERE customer_id=p_customer OR previous_owner_customer_id=p_customer
    UNION ALL SELECT 'contracts', concat('契約 ID ',id, ' ／ ', coalesce(billing_method,'請求方法未設定'))
      FROM public.contracts WHERE project_id=p_project
    UNION ALL SELECT 'billing', concat('請求予定 ',coalesce(scheduled_date::text,'日付未設定'),' ／ 発電所ID ', project_id,
      ' ／ ', CASE lifecycle WHEN 'received' THEN '入金済' WHEN 'issued' THEN '発行済' WHEN 'cancelled' THEN '取消済' ELSE '予定・要確認' END,
      CASE WHEN coalesce(frozen_amount,planned_amount) IS NOT NULL THEN concat(' ／ ',coalesce(frozen_amount,planned_amount),'円') END)
      FROM public.billing_units WHERE project_id=p_project OR recipient_customer_id=p_customer
    UNION ALL SELECT 'billing', concat(a.year,'年の請求・入金記録 ／ ',a.status,' ／ 発電所ID ',c.project_id)
      FROM public.annual_records a JOIN public.contracts c ON c.id=a.contract_id WHERE c.project_id=p_project
    UNION ALL SELECT 'recipientPlans', concat('発電所ID ',project_id,' ／ 適用開始 ',effective_from,
      CASE WHEN retired_at IS NOT NULL THEN '（終了済み）' ELSE '' END)
      FROM public.billing_recipient_plans WHERE project_id=p_project OR default_recipient_customer_id=p_customer
    UNION ALL SELECT 'maintenance', concat('保守対応ID ',id,' ／ ',inquiry_date,' ／ ',status)
      FROM public.maintenance_responses WHERE project_id=p_project
    UNION ALL SELECT 'maintenance', concat('定期保守ID ',id,' ／ ',record_date)
      FROM public.periodic_maintenance WHERE project_id=p_project
    UNION ALL SELECT 'ownership', concat(transfer_date,' ／ 所有者変更履歴ID ',id,' ／ 発電所ID ',project_id)
      FROM public.ownership_transfers WHERE project_id=p_project OR p_customer IN (from_customer_id,to_customer_id)
    UNION ALL SELECT 'noteCorrections', concat('履歴の訂正 ',created_at::date,' ／ 第',revision,'版')
      FROM public.ownership_history_notes WHERE project_id=p_project
    UNION ALL SELECT 'management', concat('管理履歴ID ',id)
      FROM public.project_management_events WHERE project_id=p_project
    UNION ALL SELECT 'todos', concat(content, CASE WHEN is_completed THEN '（完了）' ELSE '（未完了）' END)
      FROM public.project_todos WHERE project_id=p_project AND deleted_at IS NULL
    UNION ALL SELECT 'prospects', concat(project_name,' ／ 見込みID ',id)
      FROM public.prospects WHERE ownership_project_id=p_project OR new_project_id=p_project
        OR p_customer IN (candidate_customer_id,converted_customer_id)
    UNION ALL SELECT 'attachments', file_name FROM public.attachments WHERE customer_id=p_customer
  ), ranked AS (
    SELECT category,label, row_number() OVER(PARTITION BY category ORDER BY label) AS position FROM entries
  ), grouped AS (
    SELECT category, jsonb_build_object('count',count(*),
      'items',jsonb_agg(label ORDER BY position) FILTER(WHERE position <= 20)) AS value
      FROM ranked GROUP BY category
  )
  SELECT coalesce(jsonb_object_agg(category,value),'{}'::jsonb) INTO details FROM grouped;
  RETURN details;
END $$;
REVOKE ALL ON FUNCTION public.archive_review_details(bigint,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.archive_review_details(bigint,bigint) TO authenticated;

CREATE FUNCTION public.customer_archive_review(p_customer bigint, p_token text DEFAULT NULL, p_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  customer public.customers%ROWTYPE;
  details jsonb;
  blockers text[] := ARRAY[]::text[];
  token text;
BEGIN
  PERFORM public.assert_billing_runtime_access();
  IF (p_token IS NULL) <> (p_key IS NULL) THEN RAISE EXCEPTION '保管内容を確認してから実行してください。'; END IF;
  IF p_key IS NOT NULL THEN
    SELECT * INTO customer FROM public.customers WHERE id=p_customer FOR UPDATE;
  ELSE
    SELECT * INTO customer FROM public.customers WHERE id=p_customer;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION '顧客が見つかりません。'; END IF;
  IF customer.archived_at IS NOT NULL THEN
    IF p_key IS NOT NULL AND customer.archive_operation=p_key THEN RETURN jsonb_build_object('archived',true); END IF;
    RAISE EXCEPTION 'この顧客は保管済みです。';
  END IF;
  details := public.archive_review_details(p_customer,NULL);
  IF EXISTS(SELECT 1 FROM public.projects WHERE customer_id=p_customer AND archived_at IS NULL) THEN
    blockers := array_append(blockers,'管理中の発電所');
  END IF;
  IF EXISTS(SELECT 1 FROM public.billing_recipient_plans r JOIN public.projects p ON p.id=r.project_id
      WHERE r.default_recipient_customer_id=p_customer AND r.retired_at IS NULL AND p.archived_at IS NULL)
    OR EXISTS(SELECT 1 FROM public.billing_units WHERE recipient_customer_id=p_customer AND lifecycle NOT IN ('received','cancelled')) THEN
    blockers := array_append(blockers,'使用中の請求先、または処理中の請求');
  END IF;
  IF EXISTS(SELECT 1 FROM public.prospects WHERE candidate_customer_id=p_customer AND ownership_state='open') THEN
    blockers := array_append(blockers,'手続き中の見込み');
  END IF;
  token := encode(sha256(convert_to(jsonb_build_array(to_jsonb(customer),details,blockers)::text,'UTF8')),'hex');
  IF p_key IS NULL THEN
    RETURN jsonb_build_object('customerId',p_customer,'details',details,'blockers',blockers,'token',token);
  END IF;
  IF p_token <> token THEN RAISE EXCEPTION '確認後に登録内容が変わりました。保管内容をもう一度確認してください。'; END IF;
  IF cardinality(blockers) > 0 THEN RAISE EXCEPTION '% は保管前に確認が必要です。', array_to_string(blockers,'、'); END IF;
  PERFORM set_config('ageful.reviewed_customer_archive', p_customer::text, true);
  UPDATE public.customers SET archived_at=statement_timestamp(), archive_operation=p_key WHERE id=p_customer;
  PERFORM set_config('ageful.reviewed_customer_archive', '', true);
  RETURN jsonb_build_object('archived',true);
END $$;
REVOKE ALL ON FUNCTION public.customer_archive_review(bigint,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_archive_review(bigint,text,uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
