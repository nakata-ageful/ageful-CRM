-- Only after a committed rollout and explicit rollback approval.
-- Restore the previous client first. This removes the single-open guarantee.
-- If installation failed before COMMIT, use ROLLBACK instead of this script.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ageful_migration_target)<>1 OR NOT EXISTS(
    SELECT 1 FROM public.ageful_migration_target WHERE project_ref='ufawaiddntqqbjhycbxn'
  ) THEN RAISE EXCEPTION '新CRMの適用先を確認してください'; END IF;
END $$;
DROP TRIGGER check_open_transfer_insert ON public.prospects;
DROP FUNCTION public.check_open_transfer_insert();
DROP INDEX public.prospects_one_open_transfer;
COMMIT;
