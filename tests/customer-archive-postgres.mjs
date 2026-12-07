import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const db = new PGlite()
const fixture = relative => readFileSync(new URL(relative, import.meta.url), 'utf8')
const migration = fixture('../database/migrations/20261207033438_customer_archive_review.sql')
const key = 'aaaaaaaa-1111-4111-8111-111111111111'
const call = async (id, token = null, operation = null) => db.transaction(async tx => {
  await tx.exec('SET LOCAL ROLE authenticated')
  return (await tx.query('SELECT customer_archive_review($1,$2,$3) AS result', [id, token, operation])).rows[0].result
})

try {
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon;
    CREATE TABLE ageful_migration_target(project_ref text);
    INSERT INTO ageful_migration_target VALUES ('ufawaiddntqqbjhycbxn');
    SET test.authorized = 'on';
    CREATE FUNCTION assert_billing_runtime_access() RETURNS void LANGUAGE plpgsql AS $$
      BEGIN IF current_setting('test.authorized',true) IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'Access denied'; END IF; END $$;
  `)
  await db.exec(fixture('../database/schema.sql'))
  await db.exec(`
    ALTER TABLE projects ADD COLUMN archived_at timestamptz, ADD COLUMN previous_owner_customer_id bigint;
    ALTER TABLE prospects ADD COLUMN candidate_customer_id bigint, ADD COLUMN ownership_state text,
      ADD COLUMN ownership_project_id bigint, ADD COLUMN new_project_id bigint;
    CREATE TABLE billing_recipient_plans(id bigint, project_id bigint, default_recipient_customer_id bigint, effective_from date, retired_at timestamptz);
    CREATE TABLE billing_recipient_plan_overrides(recipient_customer_id bigint);
    CREATE TABLE billing_units(project_id bigint, recipient_customer_id bigint, scheduled_date date, lifecycle text, planned_amount bigint, frozen_amount bigint);
    CREATE TABLE ownership_transfers(id bigint, project_id bigint, from_customer_id bigint, to_customer_id bigint, transfer_date date);
    CREATE TABLE ownership_history_notes(project_id bigint, created_at timestamptz, revision int);
    CREATE TABLE project_management_events(id bigint, project_id bigint);
    CREATE TABLE project_todos(project_id bigint, content text, is_completed boolean, deleted_at timestamptz);
    INSERT INTO customers(id,name) VALUES (1,'合成顧客'),(2,'契約中'),(3,'請求処理中'),(4,'別の合成顧客');
    INSERT INTO projects(id,customer_id,project_name,previous_owner_customer_id) VALUES (10,2,'合成発電所',1);
    INSERT INTO billing_units VALUES (10,1,'2026-10-17','received',55000,55000),(10,3,NULL,'issued',55000,55000);
    INSERT INTO ownership_transfers VALUES (1,10,1,2,'2026-10-17');
    INSERT INTO attachments(customer_id,file_name,file_url,file_type) VALUES (1,'合成資料.pdf','https://example.invalid/sample','pdf');
  `)
  await db.exec(migration)
  const original = await call(1)
  assert.deepEqual(original.blockers, [])
  assert.match(original.details.billing.items[0], /入金済.*55000円/)
  assert.equal(original.details.ownership.count, 1)
  assert.equal(original.details.attachments.items[0], '合成資料.pdf')
  assert.equal((await db.query('SELECT archived_at FROM customers WHERE id=1')).rows[0].archived_at, null)
  assert.deepEqual((await call(2)).blockers, ['管理中の発電所'])
  assert.deepEqual((await call(3)).blockers, ['使用中の請求先、または処理中の請求'])
  await assert.rejects(call(2, (await call(2)).token, key), /管理中の発電所/)
  await assert.rejects(db.exec("UPDATE customers SET archive_operation='aaaaaaaa-1111-4111-8111-111111111111',archived_at=now() WHERE id=4"), /確認画面/)
  await db.exec("UPDATE customers SET notes='合成の更新' WHERE id=1")
  await assert.rejects(call(1, original.token, key), /登録内容が変わりました/)
  await db.exec("SET test.authorized='off'")
  await assert.rejects(call(1), /Access denied/)
  await db.exec("SET test.authorized='on'")
  const fresh = await call(1)
  assert.deepEqual(await call(1, fresh.token, key), { archived: true })
  assert.deepEqual(await call(1, fresh.token, key), { archived: true })
  assert.equal((await db.query('SELECT count(*)::int AS n FROM customers')).rows[0].n, 4)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM attachments WHERE customer_id=1')).rows[0].n, 1)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM ownership_transfers WHERE from_customer_id=1')).rows[0].n, 1)
  await assert.rejects(db.exec("INSERT INTO projects(customer_id,project_name) VALUES (1,'再割当')"), /新しい紐付け/)
  await assert.rejects(db.exec("UPDATE customers SET name='別名' WHERE id=1"), /閲覧のみ/)
  await db.exec("UPDATE billing_units SET frozen_amount=56000 WHERE recipient_customer_id=1")
  const detail = (await db.query('SELECT archive_review_details(NULL,10) result')).rows[0].result
  assert.equal(detail.billing.count, 2)
  assert.equal(detail.ownership.count, 1)
  assert.equal((await db.query("SELECT has_function_privilege('anon','customer_archive_review(bigint,text,uuid)','EXECUTE') AS allowed")).rows[0].allowed, false)
  console.log('PASS: review details, stale confirmation, authorized archive, blocked assignments, retry and preserved history')
} catch (error) {
  console.error(error.message, error.where ?? '')
  process.exitCode = 1
} finally {
  await db.close()
}
