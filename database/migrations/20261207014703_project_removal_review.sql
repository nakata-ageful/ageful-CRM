BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ageful_migration_target) <> 1 OR NOT EXISTS (
    SELECT 1 FROM public.ageful_migration_target WHERE project_ref = 'ufawaiddntqqbjhycbxn'
  ) THEN RAISE EXCEPTION 'Wrong project'; END IF;
END $$;

-- Retain the existing archive and hard-delete protections. Only the reviewed,
-- single-project operation can archive a duplicate with ownership history.
DO $patch$
DECLARE
  original text := pg_get_functiondef('public.guard_duplicate_archive_parent()'::regprocedure);
  fragment text;
BEGIN
  FOREACH fragment IN ARRAY ARRAY[
    'EXISTS(SELECT 1 FROM public.ownership_transfers WHERE project_id=OLD.id)',
    'EXISTS(SELECT 1 FROM public.billing_recipient_plans WHERE project_id=OLD.id)'
  ] LOOP
    IF length(original) - length(replace(original, fragment, '')) <> length(fragment) THEN
      RAISE EXCEPTION 'Unexpected archive guard definition';
    END IF;
    original := replace(original, fragment,
      '(current_setting(''ageful.reviewed_project_removal'',true) IS DISTINCT FROM OLD.id::text AND ' || fragment || ')');
  END LOOP;
  EXECUTE original;
END $patch$;

CREATE FUNCTION public.project_removal_review(p_project bigint, p_keep bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  target public.projects%ROWTYPE;
  retained public.projects%ROWTYPE;
  summaries jsonb;
  blockers text[] := ARRAY[]::text[];
  identity jsonb;
  target_contracts jsonb;
  keep_contracts jsonb;
BEGIN
  PERFORM public.assert_billing_runtime_access();
  IF p_project IS NULL OR p_keep IS NULL OR p_project = p_keep THEN
    RAISE EXCEPTION '一覧から外す発電所と残す発電所を選んでください。';
  END IF;
  SELECT * INTO target FROM public.projects WHERE id = p_project AND archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '一覧から外す発電所が見つかりません。'; END IF;
  SELECT * INTO retained FROM public.projects WHERE id = p_keep AND archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '残す発電所が見つかりません。'; END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id), '[]'::jsonb) INTO target_contracts
    FROM public.contracts c WHERE c.project_id = p_project AND c.archived_at IS NULL;
  SELECT coalesce(jsonb_agg(c.id ORDER BY c.id), '[]'::jsonb) INTO keep_contracts
    FROM public.contracts c WHERE c.project_id = p_keep AND c.archived_at IS NULL;

  SELECT jsonb_build_object(
    'contracts', (SELECT count(*) FROM public.contracts WHERE project_id = p_project),
    'billing', (SELECT count(*) FROM public.billing_units WHERE project_id = p_project)
      + (SELECT count(*) FROM public.annual_records a JOIN public.contracts c ON c.id = a.contract_id WHERE c.project_id = p_project),
    'recipientPlans', (SELECT count(*) FROM public.billing_recipient_plans WHERE project_id = p_project),
    'maintenance', (SELECT count(*) FROM public.maintenance_responses WHERE project_id = p_project)
      + (SELECT count(*) FROM public.periodic_maintenance WHERE project_id = p_project),
    'ownership', (SELECT count(*) FROM public.ownership_transfers WHERE project_id = p_project),
    'lastTransferDate', (SELECT max(transfer_date) FROM public.ownership_transfers WHERE project_id = p_project),
    'noteCorrections', (SELECT count(*) FROM public.ownership_history_notes WHERE project_id = p_project),
    'management', (SELECT count(*) FROM public.project_management_events WHERE project_id = p_project),
    'todos', (SELECT count(*) FROM public.project_todos WHERE project_id = p_project AND deleted_at IS NULL),
    'prospects', (SELECT count(*) FROM public.prospects WHERE ownership_project_id = p_project OR new_project_id = p_project)
  ) INTO summaries;

  IF jsonb_array_length(target_contracts) > 0 AND
    (jsonb_array_length(target_contracts) <> 1 OR jsonb_array_length(keep_contracts) <> 1
      OR EXISTS (SELECT 1 FROM public.contracts c WHERE c.project_id = p_project AND c.archived_at IS NULL AND (
        nullif(trim(c.billing_method), '') IS NOT NULL OR nullif(trim(c.billing_due_day), '') IS NOT NULL
        OR c.maintenance_start_date IS NOT NULL OR c.subcontract_start_date IS NOT NULL
        OR coalesce(c.billing_amount_ex, 0) <> 0 OR coalesce(c.billing_amount_inc, 0) <> 0
        OR coalesce(c.annual_maintenance_ex, 0) <> 0 OR coalesce(c.annual_maintenance_inc, 0) <> 0
      ))
      OR EXISTS (SELECT 1 FROM public.contracts c WHERE c.canonical_contract_id = (target_contracts->0->>'id')::bigint)) THEN
    blockers := array_append(blockers, '運用中の契約、または残す側と照合できない契約');
  END IF;
  IF (summaries->>'billing')::bigint > 0
    OR EXISTS (SELECT 1 FROM public.invoice_import_evidence WHERE project_id = p_project)
    OR EXISTS (SELECT 1 FROM public.invoice_recipient_initializations WHERE project_id = p_project)
    OR EXISTS (SELECT 1 FROM public.billing_cycle_rules WHERE project_id = p_project) THEN
    blockers := array_append(blockers, '請求・入金の記録または設定');
  END IF;
  IF (summaries->>'maintenance')::bigint > 0 OR (summaries->>'management')::bigint > 0 THEN
    blockers := array_append(blockers, '保守・管理の記録');
  END IF;
  IF (summaries->>'prospects')::bigint > 0 THEN
    blockers := array_append(blockers, '見込み管理の紐付け');
  END IF;
  IF EXISTS (SELECT 1 FROM public.projects WHERE canonical_project_id = p_project) THEN
    blockers := array_append(blockers, 'この発電所を参照する保管済みの案件');
  END IF;

  identity := jsonb_build_object(
    'projectId', p_project,
    'keepId', p_keep,
    'projectCustomerId', target.customer_id,
    'keepCustomerId', retained.customer_id,
    'projectName', coalesce(nullif(target.plant_name,''), target.project_name),
    'keepName', coalesce(nullif(retained.plant_name,''), retained.project_name),
    'projectContractId', target_contracts->0->'id',
    'keepContractId', keep_contracts->0
  );
  RETURN identity || jsonb_build_object(
    'counts', summaries,
    'blockers', to_jsonb(blockers),
    'token', encode(sha256(convert_to((identity || jsonb_build_object(
      'counts', summaries, 'blockers', blockers, 'project', to_jsonb(target), 'keep', to_jsonb(retained),
      'contracts', target_contracts, 'keepContracts', keep_contracts
    ))::text, 'UTF8')), 'hex')
  );
END $$;
REVOKE ALL ON FUNCTION public.project_removal_review(bigint,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.project_removal_review(bigint,bigint) TO authenticated;

CREATE FUNCTION public.project_removal_confirm(p_project bigint, p_keep bigint, p_token text, p_key uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  review jsonb;
  prior public.duplicate_archive_events%ROWTYPE;
BEGIN
  PERFORM public.assert_billing_runtime_access();
  IF p_project IS NULL OR p_keep IS NULL OR p_project = p_keep
    OR p_key IS NULL OR p_token IS NULL OR p_token !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION '保管内容を確認してから実行してください。';
  END IF;
  -- The same project lock is used by the existing archive reference guards.
  PERFORM id FROM public.projects WHERE id IN (p_project, p_keep) ORDER BY id FOR UPDATE;
  SELECT * INTO prior FROM public.duplicate_archive_events WHERE operation_key = p_key;
  IF FOUND THEN
    IF prior.actor_user_id = auth.uid() AND prior.before_snapshot->>'token' = p_token
      AND prior.after_snapshot->>'projectId' = p_project::text
      AND prior.after_snapshot->>'keepId' = p_keep::text THEN RETURN true; END IF;
    RAISE EXCEPTION '確認画面を開き直してください。';
  END IF;
  review := public.project_removal_review(p_project, p_keep);
  IF review->>'token' <> p_token THEN
    RAISE EXCEPTION '確認後に登録内容が変わりました。もう一度確認してください。';
  END IF;
  IF jsonb_array_length(review->'blockers') <> 0 THEN
    RAISE EXCEPTION '処理中の記録があるため、この発電所は一覧から外せません。';
  END IF;

  PERFORM set_config('ageful.archive_unused_write', 'yes', true);
  PERFORM set_config('ageful.reviewed_project_removal', p_project::text, true);
  IF review->>'projectContractId' IS NOT NULL THEN
    UPDATE public.contracts
      SET archived_at = statement_timestamp(), archive_reason = '重複した発電所と一緒に保管',
        canonical_contract_id = (review->>'keepContractId')::bigint
      WHERE id = (review->>'projectContractId')::bigint AND project_id = p_project AND archived_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION '契約の状態が変わりました。もう一度確認してください。'; END IF;
  END IF;
  UPDATE public.projects
    SET archived_at = statement_timestamp(), archive_reason = '重複登録のため、履歴を保管して一覧から削除', canonical_project_id = p_keep
    WHERE id = p_project AND archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '一覧の状態が変わりました。もう一度確認してください。'; END IF;
  PERFORM set_config('ageful.reviewed_project_removal', '', true);
  PERFORM set_config('ageful.archive_unused_write', '', true);

  INSERT INTO public.duplicate_archive_events(operation_key,actor_user_id,reason,before_snapshot,after_snapshot)
    VALUES(p_key,auth.uid(),'発電所一覧から削除（履歴保管）',review,
      jsonb_build_object('projectId',p_project,'keepId',p_keep,'archivedAt',statement_timestamp()));
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.project_removal_confirm(bigint,bigint,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.project_removal_confirm(bigint,bigint,text,uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
