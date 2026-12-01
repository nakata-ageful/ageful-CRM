BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
DO $$ BEGIN
 IF (SELECT count(*) FROM public.ageful_migration_target)<>1 OR NOT EXISTS(
  SELECT 1 FROM public.ageful_migration_target WHERE project_ref='ufawaiddntqqbjhycbxn') THEN
  RAISE EXCEPTION 'Wrong project: Todo deletion is for the new application only';
 END IF;
END $$;

ALTER TABLE public.project_todos ADD COLUMN deleted_at timestamptz;
ALTER POLICY project_todos_read ON public.project_todos
 USING(deleted_at IS NULL AND created_by=(SELECT auth.uid()) AND (SELECT public.project_todo_access()));
ALTER POLICY project_todos_insert ON public.project_todos
 WITH CHECK(deleted_at IS NULL AND created_by=(SELECT auth.uid()) AND (SELECT public.project_todo_access()));
ALTER POLICY project_todos_update ON public.project_todos
 USING(deleted_at IS NULL AND created_by=(SELECT auth.uid()) AND (SELECT public.project_todo_access()))
 WITH CHECK(deleted_at IS NULL AND created_by=(SELECT auth.uid()) AND (SELECT public.project_todo_access()));
COMMENT ON TABLE public.project_todos IS '発電所ごとのTodo。削除したタスクはバックアップに保存し、通常の一覧から除く。';

-- The definer can mark a row deleted while the public table policies prevent direct deletion,
-- restoring a deleted row, and reusing its ID after a delayed create retry.
CREATE FUNCTION public.project_todo_delete(p_id uuid,p_project bigint,p_revision integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE item public.project_todos%ROWTYPE;
BEGIN
 IF NOT public.project_todo_access() THEN
  RAISE EXCEPTION 'ログイン・Todoの利用権限を確認してください' USING ERRCODE='42501';
 END IF;
 IF p_id IS NULL OR p_project IS NULL OR p_project<1 OR p_revision IS NULL OR p_revision<1 THEN
  RAISE EXCEPTION '削除するTodoを確認してください';
 END IF;
 SELECT * INTO item FROM public.project_todos
  WHERE id=p_id AND project_id=p_project AND created_by=auth.uid() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Todoが見つかりません。読み込み直してください'; END IF;
 IF item.deleted_at IS NOT NULL THEN RETURN true; END IF;
 IF item.revision<>p_revision THEN
  RAISE EXCEPTION 'Todoが更新されています。読み込み直して確認してください' USING ERRCODE='40001';
 END IF;
 -- The existing update trigger enforces the archived-project guard and advances revision.
 UPDATE public.project_todos SET deleted_at=clock_timestamp() WHERE id=item.id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.project_todo_delete(uuid,bigint,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.project_todo_delete(uuid,bigint,integer) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
