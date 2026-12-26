-- New CRM only. Before rollout run this read-only check:
-- SELECT ownership_project_id, count(*) FROM public.prospects
-- WHERE ownership_state='open' AND ownership_project_id IS NOT NULL
-- GROUP BY ownership_project_id HAVING count(*)>1;
-- Stop if rows exist. Have operators review and withdraw extra cases via CRM.
-- Apply this entire file before deploying the new UI. No row changes.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ageful_migration_target)<>1 OR NOT EXISTS(
    SELECT 1 FROM public.ageful_migration_target WHERE project_ref='ufawaiddntqqbjhycbxn'
  ) THEN RAISE EXCEPTION '新CRMの適用先を確認してください'; END IF;
  IF EXISTS (SELECT ownership_project_id FROM public.prospects
    WHERE ownership_state='open' AND ownership_project_id IS NOT NULL
    GROUP BY ownership_project_id HAVING count(*)>1)
  THEN RAISE EXCEPTION '引継ぎ見込みの重複を確認してください'; END IF;
END $$;
CREATE UNIQUE INDEX prospects_one_open_transfer ON public.prospects(ownership_project_id)
  WHERE ownership_state='open' AND ownership_project_id IS NOT NULL;
-- The workflow already holds the project row FOR UPDATE. Return a business
-- rejection (P0001) to legacy clients too, so no uncertain-write retry remains.
-- The unique index above is the final guarantee for concurrent transactions.
CREATE FUNCTION public.check_open_transfer_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.prospects
    WHERE ownership_project_id=NEW.ownership_project_id AND ownership_state='open')
  THEN RAISE EXCEPTION 'この発電所の引継ぎ見込みは登録済みです。進行中の見込みを開いてください'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.check_open_transfer_insert() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER check_open_transfer_insert BEFORE INSERT ON public.prospects
  FOR EACH ROW WHEN (NEW.ownership_project_id IS NOT NULL AND NEW.ownership_state='open')
  EXECUTE FUNCTION public.check_open_transfer_insert();
COMMIT;
