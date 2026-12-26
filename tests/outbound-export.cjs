// Synthetic-only regression test including the actual download handlers. No database or browser.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const React = require('react')
const root = path.resolve(__dirname, '..')
const cache = new Map()
const denied = () => { throw Error('Unexpected action or database access') }
const sentinel = 'FAKE_UNSELECTED'
const example = {
  version: 2, exported_at: '2026-12-13T16:00:00.123456+00:00',
  projects: [{ id: 123, grid_id: 'AA00123D24', customer_id: 789, internal: sentinel, project_name: '架空', notes: sentinel }],
  contracts: [{ project_id: 123, plan_weeding: '年2回', private_field: sentinel }],
  customers: [{ id: 789, name: sentinel }], prospects: [], annual_records: [], maintenance_responses: [], periodic_maintenance: [],
  project_management_events: [], billing_units: [{ private: sentinel }], unknown_future_table: [sentinel], backup_scope: sentinel,
}
const before = JSON.stringify(example)
let format, selection, target, blob, slot
const mocks = {
  react: { ...React, useRef: () => ({ current: null }), useState: initial => {
    const value = typeof initial === 'function' ? initial() : initial
    const index = slot++
    return [index === 8 ? format : index === 9 || index === 13 ? selection : index === 12 ? target : value, () => {}]
  } },
  'react/jsx-runtime': require('react/jsx-runtime'),
  '../lib/actions': { exportAllData: async () => example },
  '../components/Toast': { useToast: () => () => {} },
  '../lib/supabase': { hasSupabaseEnv: true },
  '../lib/billing-runtime': { billingRuntimeEnabled: true },
  '../lib/restore-safety': { RESTORE_DISABLED_MESSAGE: '復元停止' },
  '../lib/billing-unit-csv': {}, '../lib/billing-unit-storage': {},
}
function load(file) {
  if (cache.has(file)) return cache.get(file)
  const exports = {}
  cache.set(file, exports)
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  vm.runInNewContext(code, { exports, Date, Blob, alert: msg => assert.fail(msg),
    URL: { createObjectURL: b => { blob = b; return 'blob:test' }, revokeObjectURL: () => {} },
    document: { createElement: () => ({ click() {} }) },
    require: spec => {
      if (Object.hasOwn(mocks, spec)) return mocks[spec]
      if (!spec.startsWith('.')) denied()
      return load(path.resolve(path.dirname(file), spec + '.ts'))
    },
  })
  return exports
}
const { crmExclusions, selectedJson } = load(path.join(root, 'src/lib/outbound-export.ts'))
const { EXPORT_FIELD_DEFS } = load(path.join(root, 'src/lib/export-fields.ts'))
const { CsvImport } = load(path.join(root, 'src/views/CsvImport.tsx'))
const snapshot = (patch = {}) => JSON.parse(JSON.stringify(crmExclusions({ ...example, ...patch })))
assert.deepEqual(snapshot(), {
  schema: 'ageful.crm-exclusions.v1', exportedAt: '2026-12-13T16:00:00.123Z',
  records: [{ crmProjectId: '123', equipmentId: 'AA00123D24', crmSalesStatus: 'contracted_weeding' }],
})
const project = example.projects[0], contract = example.contracts[0]
const archived_at = '2026-08-03T12:00:00.000Z'
const event = { id: 1, project_id: 123, scope: 'all', action: 'end', effective_date: '2026-12-13', reason: sentinel }
const status = patch => snapshot(patch).records[0].crmSalesStatus
assert.equal(snapshot({ projects: [project, { id: 124, archived_at }] }).records.length, 1)
assert.equal(status({ contracts: [{ ...contract, archived_at }, { project_id: 123 }] }), 'existing_customer')
assert.equal(status({ contracts: [{ project_id: 123, maintenance_contract_date: '2026-01-01' }] }), 'contracted_other')
assert.equal(status({ contracts: [{ ...contract, maintenance_start_date: '2027-01-01' }] }), 'review')
assert.equal(status({ contracts: [contract, contract] }), 'review')
assert.equal(status({ projects: [{ id: 123, customer_pending: true }], contracts: [{ project_id: 123 }] }), 'in_discussion')
assert.equal(status({ projects: [{ ...project, owner_unconfirmed_on: '2026-01-01' }] }), 'review')
assert.equal(status({ project_management_events: [event] }), 'ended')
assert.equal(status({ project_management_events: [{ ...event, scope: 'maintenance' }] }), 'review')
assert.equal(status({ project_management_events: [{ ...event, effective_date: '2026-12-14' }] }), 'contracted_weeding')
assert.equal(status({ project_management_events: [event, { ...event, id: 2, action: 'resume', effective_date: '2026-12-14' }] }), 'contracted_weeding')
assert.equal(snapshot({ projects: [{ ...project, grid_id: ' ＡＡ００１２３ｄ２４ ' }] }).records[0].equipmentId, 'AA00123D24')
assert.equal(snapshot({ projects: [{ ...project, grid_id: sentinel }] }).records[0].equipmentId, null)
assert.equal(snapshot({ projects: [{ ...project, grid_id: null }] }).records[0].equipmentId, null)
assert.throws(() => snapshot({ projects: [project, project] }))
assert.throws(() => snapshot({ projects: [{ ...project, id: 0 }] }))
assert.throws(() => snapshot({ projects: [{ ...project, archived_at }] }))
assert.throws(() => snapshot({ project_management_events: undefined }))
assert.throws(() => snapshot({ contracts: [{ project_id: 999 }] }))
const all = Object.fromEntries(EXPORT_FIELD_DEFS.map(t => [t.key, Object.fromEntries(t.fields.map(f => [f.key, true]))]))
const visible = selectedJson(example, all)
assert.equal(visible.projects[0].internal, undefined)
assert.equal(visible.contracts[0].private_field, undefined)
assert.equal(visible.projects[0].notes, sentinel)
assert.equal(visible.billing_units, undefined)
assert.equal(visible.unknown_future_table, undefined)

const { tableCsv, defaults, targets, columnsFor, csvTables, exampleData, exportGrid } = load(path.join(root, 'src/lib/table-export.ts'))
for (const scope of [...Object.keys(targets).map(k=>[k]),Object.keys(targets)]) {
  const tables = csvTables(scope)
  const columns = columnsFor(scope,defaults(scope))
  assert.equal(columns.length,scope.flatMap(k=>targets[k].fields).length - (scope.length>1 ? 3 : 0))
  const names = columnsFor(scope,Object.fromEntries(tables.map(t=>[t.key,Object.fromEntries(t.fields.map(f=>[f.key,true]))]))).map(c=>c.label)
  assert.equal(new Set(names).size,names.length,scope)
}
assert.throws(()=>tableCsv(example,['annual_records'],defaults(['annual_records'])))
assert.throws(()=>tableCsv({...example, projects:[project,project]},['projects','contracts'],defaults(['projects','contracts'])))
assert.throws(()=>tableCsv({...example, contracts:null},['projects','contracts'],defaults(['projects','contracts'])))
assert.throws(()=>tableCsv(example,['projects'],{projects:{internal:true}}))
assert.equal(tableCsv(example,['projects'],{projects:{grid_id:true}}),'設備ID\r\nAA00123D24')
assert.equal(tableCsv({...example,projects:[]},['projects'],{projects:{grid_id:true}}),'設備ID')
assert.equal(tableCsv({...example,projects:[{notes:'  =1+1'}]},['projects'],{projects:{notes:true}}),"備考\r\n'  =1+1")
assert.equal(tableCsv({...example,prospects:[{apply_tasks:{確認:true,申込:false}}]},['prospects'],
  {prospects:{apply_tasks:true}}).split('\r\n')[1], '確認：はい、申込：いいえ')
assert.equal(tableCsv({...example,version:1,contracts:[{id:10,project_id:123}],annual_records:[{contract_id:10,year:2026}]},
  ['projects','annual_records'],{projects:{grid_id:true},annual_records:{year:true}}),'種類,設備ID,年度\r\n請求記録,AA00123D24,2026')
const groups = Object.keys(targets).filter(k=>k!=='annual_records')
for (let mask=1;mask<2**groups.length;mask++) {
  const keys = groups.filter((k,i)=>mask & (1<<i))
  const grid = exportGrid(exampleData,keys,defaults(keys))
  assert.equal(new Set(grid.headers).size,grid.headers.length)
  assert.ok(grid.rows.every(row=>row.length===grid.headers.length))
  if(keys.includes('billing_units')) {
    const amounts=grid.rows.map(r=>r[grid.headers.indexOf('金額（税込）')]).filter(Boolean)
    assert.equal(amounts.join(','),'55000,110000')
  }
}
// Totals include every plant even with a truncated preview or partially hidden fees.
const onlyAnnual={amounts:{annual:true}}
const partial=exportGrid(exampleData,['amounts'],onlyAnnual,1)
assert.equal(partial.rows.length,1)
assert.equal(partial.footer.join(','),'合計,165000')
assert.equal(tableCsv(exampleData,['amounts'],onlyAnnual).split('\r\n')[1],'金額確認,55000')
assert.throws(()=>tableCsv({...exampleData,contracts:[...exampleData.contracts,{id:9,project_id:1}]},
  ['amounts'],onlyAnnual),/契約が複数/)
const both=['billing_units','amounts']
const mixed=exportGrid(exampleData,both,defaults(both))
assert.equal(mixed.rows.map(r=>r[mixed.headers.indexOf('発電所名')]).join(','),'東発電所,西発電所,東発電所,西発電所')
assert.equal(mixed.footer[mixed.headers.indexOf('記録額の年間合計（全費目）')],'165000')
const unsafe={...exampleData,billing_units:[{...exampleData.billing_units[0],plan_note:'=1+2'}]}
assert.equal(tableCsv(unsafe,['billing_units'],{billing_units:{note:true}}),"備考\r\n'=1+2")
const mismatch = {...exampleData,billing_units:[{...exampleData.billing_units[0],contract_id:2}]}
const billKeys=['billing_units','contracts']
const grid=exportGrid(mismatch,billKeys,defaults(billKeys))
assert.equal(grid.rows[0][grid.headers.indexOf('契約ID')],'')
assert.equal(grid.total,3)
assert.throws(()=>exportGrid(exampleData,['customers','projects'],defaults(['customers'])))
function buttons(node) {
  if (Array.isArray(node)) return node.flatMap(buttons)
  if (!node?.props) return []
  return [...(node.type === 'button' ? [node] : []), ...buttons(node.props.children)]
}
async function download(label, kind = 'json', scope = ['projects','contracts']) {
  blob = null; slot = 0; format = kind; target = scope
  selection = { projects: { grid_id: true, internal: true }, contracts: { plan_weeding: true } }
  const button = buttons(CsvImport({ onReload: denied })).find(b => String(b.props.children).includes(label))
  assert.ok(button && !button.props.disabled)
  await button.props.onClick()
  assert.ok(blob, label)
  return blob.text()
}
;(async () => {
  const label = 'JSONをダウンロード'
  assert.deepEqual(JSON.parse(await download(label)), {
    version: 2, exported_at: example.exported_at, projects: [{ grid_id: 'AA00123D24' }], contracts: [{ plan_weeding: '年2回' }],
  })
  for (const scope of [['contracts','projects'], ['projects','contracts']]) {
    const csv = await download('CSVをダウンロード', 'csv', scope)
    assert.equal(csv, '設備ID,除草プラン\r\nAA00123D24,年2回')
    assert.ok(csv.includes('AA00123D24') && csv.includes('年2回') && !csv.includes(sentinel))
  }
  assert.deepEqual(JSON.parse(await download('営業除外用JSON')), snapshot())
  assert.deepEqual(JSON.parse(await download('全アプリデータを保存')), example)
  assert.equal(JSON.stringify(example), before)
  console.log('PASS: selective JSON, CSV and joined CSV, full backup, CRM exclusions, archives, pending, end and resume')
})().catch(e => { console.error(e); process.exitCode = 1 })
