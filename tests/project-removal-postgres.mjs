import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const readMigration = name => readFileSync(new URL(`../database/migrations/${name}.sql`, import.meta.url), 'utf8')
const prior = readMigration('20261015063227_archive_unused_duplicates')
const migration = readMigration('20261207014703_project_removal_review')
const constraints = prior.slice(prior.indexOf('ALTER TABLE public.projects ADD COLUMN'), prior.indexOf('CREATE INDEX active_contract_project_idx'))
const archiveGuard = prior.slice(prior.indexOf('CREATE FUNCTION public.guard_duplicate_archive_parent'), prior.indexOf('-- Reject new operations'))
const eventTable = prior.slice(prior.indexOf('CREATE TABLE public.duplicate_archive_events'), prior.indexOf('-- Only operational readers'))
const db = new PGlite()
const actor = '11111111-1111-4111-8111-111111111111'
const key = 'aaaaaaaa-1111-4111-8111-111111111111'
const operator = fn => db.transaction(async tx => {
  await tx.exec('SET LOCAL ROLE authenticated')
  return fn(tx)
})
const review = (id, keep) => operator(async tx => (await tx.query('SELECT project_removal_review($1,$2) value', [id, keep])).rows[0].value)
const confirm = (id, keep, token) => operator(async tx => (await tx.query('SELECT project_removal_confirm($1,$2,$3,$4) value', [id, keep, token, key])).rows[0].value)

try {
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA public, auth TO authenticated,anon;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT current_setting('test.actor',true)::uuid $$;
    SET test.actor = '${actor}'; SET test.authorized = 'on';
    CREATE FUNCTION public.assert_billing_runtime_access() RETURNS void LANGUAGE plpgsql AS $$
      BEGIN IF current_setting('test.authorized',true) IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'Access denied'; END IF; END $$;
    CREATE FUNCTION public.reject_audit_row_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Immutable audit'; END $$;
    CREATE TABLE ageful_migration_target(project_ref text);
    INSERT INTO ageful_migration_target VALUES ('ufawaiddntqqbjhycbxn');
    CREATE TABLE projects(id bigint PRIMARY KEY, customer_id bigint, plant_name text, project_name text);
    CREATE TABLE contracts(id bigint PRIMARY KEY, project_id bigint, billing_method text, billing_due_day text,
      maintenance_start_date date, subcontract_start_date date, billing_amount_ex numeric, billing_amount_inc numeric,
      annual_maintenance_ex numeric, annual_maintenance_inc numeric);
    CREATE TABLE annual_records(id bigint, contract_id bigint);
    CREATE TABLE ownership_transfers(id bigint, project_id bigint, transfer_date date);
    CREATE TABLE ownership_history_notes(project_id bigint, content text);
    CREATE TABLE project_todos(project_id bigint, deleted_at timestamptz);
    CREATE TABLE prospects(ownership_project_id bigint, new_project_id bigint);
  `)
  for (const table of ['billing_units','billing_recipient_plans','invoice_import_evidence','invoice_recipient_initializations',
    'project_management_events','maintenance_responses','periodic_maintenance','billing_cycle_rules']) {
    await db.exec(`CREATE TABLE ${table}(project_id bigint)`)
  }
  await db.exec('ALTER TABLE billing_units ADD COLUMN contract_id bigint; ALTER TABLE invoice_import_evidence ADD COLUMN contract_snapshot jsonb')
  await db.exec(constraints + eventTable + archiveGuard)
  await db.exec(`
    INSERT INTO projects VALUES (61,10,'合成発電所','合成発電所'),(5,20,'合成発電所','合成発電所'),(9,20,'確認待ち','確認待ち');
    INSERT INTO contracts(id,project_id) VALUES (100,61),(101,5);
    INSERT INTO billing_recipient_plans VALUES (61);
    INSERT INTO ownership_transfers VALUES (1,61,'2026-10-17');
    INSERT INTO ownership_history_notes VALUES (61,'合成の訂正');
    INSERT INTO project_todos VALUES (61,NULL),(61,now());
    INSERT INTO maintenance_responses VALUES (9);
  `)
  const records = async () => (await db.query('SELECT * FROM projects ORDER BY id')).rows
  const before = await records()
  await db.exec(migration)
  assert.deepEqual(await records(), before)
  await assert.rejects(db.exec('DELETE FROM projects WHERE id = 61'), /保管済みデータ/)
  await assert.rejects(db.exec(`SET LOCAL ageful.archive_unused_write='yes';
    UPDATE projects SET archived_at=now(), archive_reason='別の手順',canonical_project_id=5 WHERE id=61;`), /運用記録/)

  const denied = await review(9,5)
  assert.deepEqual(denied.blockers, ['保守・管理の記録'])
  await assert.rejects(confirm(9,5,denied.token), /一覧から外せません/)
  const initial = await review(61,5)
  assert.deepEqual(initial.blockers, [])
  assert.equal(initial.counts.ownership, 1)
  assert.equal(initial.counts.recipientPlans, 1)
  assert.equal(initial.counts.noteCorrections, 1)
  assert.equal(initial.counts.todos, 1)
  assert.equal(initial.counts.lastTransferDate, '2026-10-17')
  assert.deepEqual(await records(), before, 'Preview and denied confirmations do not change project records')
  await db.exec(`INSERT INTO ownership_history_notes VALUES (61,'合成の追記')`)
  await assert.rejects(confirm(61,5,initial.token), /登録内容が変わりました/)
  await db.exec(`SET test.authorized = 'off'`)
  await assert.rejects(review(61,5), /Access denied/)
  await db.exec(`SET test.authorized = 'on'`)
  const current = await review(61,5)
  assert.equal(await confirm(61,5,current.token), true)
  assert.equal(await confirm(61,5,current.token), true, 'Retry returns original success')
  const after = await records()
  assert.deepEqual(after.slice(0,2), before.slice(0,2), 'Retained project and unrelated project are untouched')
  assert.ok(after[2].archived_at)
  assert.equal(after[2].canonical_project_id, 5)
  assert.equal((await db.query('SELECT canonical_contract_id FROM contracts WHERE id=100')).rows[0].canonical_contract_id, 101)
  assert.equal((await db.query('SELECT archived_at FROM contracts WHERE id=101')).rows[0].archived_at, null)
  assert.equal((await db.query('SELECT count(*)::int n FROM billing_recipient_plans WHERE project_id=61')).rows[0].n, 1)
  assert.equal((await db.query('SELECT count(*)::int n FROM ownership_transfers WHERE project_id=61')).rows[0].n, 1)
  assert.equal((await db.query('SELECT count(*)::int n FROM ownership_history_notes WHERE project_id=61')).rows[0].n, 2)
  assert.equal((await db.query('SELECT count(*)::int n FROM project_todos WHERE project_id=61')).rows[0].n, 2)
  assert.equal((await db.query('SELECT count(*)::int n FROM duplicate_archive_events')).rows[0].n, 1)
  assert.ok((await review(5,9)).blockers.includes('この発電所を参照する保管済みの案件'))
  assert.equal((await db.query("SELECT has_function_privilege('anon','project_removal_confirm(bigint,bigint,text,uuid)','EXECUTE') granted")).rows[0].granted, false)
  console.log('PASS: review, authorization, stale confirmation, blockers, retained records, audit and retry')
} catch (error) {
  console.error(error.message, error.where ?? '')
  process.exitCode = 1
} finally {
  await db.close()
}
