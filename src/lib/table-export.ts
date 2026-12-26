import {amountFields,amountReader,colLetter,feeKeys,sumKeys} from './export-amounts'
import { billingUnitFromStorage } from './billing-unit-storage'
import { billingUnitStatusLabel, resolveUnitAmount } from './billing-unit'
import type { ExportData } from './actions'
import { EXPORT_FIELD_DEFS } from './export-fields'
import { customerDisplayName } from './customer-search'

type Row = Record<string, unknown>
type Records = Partial<Record<string, Row>>
type Selection = Record<string, Record<string, boolean>>
export const targets: Record<string, {label: string; fields: string[]}> = {
  projects: {label:'発電所', fields:['plant_display','grid_id','site_address','archive_status']},
  customers: {label:'顧客', fields:['display_name','phone']},
  contracts: {label:'契約', fields:['id','maintenance_start_date','billing_method','archive_status']},
  billing_units: {label:'請求', fields:['plant','recipient','scheduled','status','amount','basis']},
  amounts: {label:'金額確認', fields:amountFields.map(f=>f.key)},
  annual_records: {label:'請求記録', fields:['year','billing_date','received_date','status']},
  maintenance_responses: {label:'保守対応', fields:['response_no','inquiry_date','status','situation']},
  periodic_maintenance: {label:'定期保守', fields:['record_date','work_type','content']},
  prospects: {label:'見込み', fields:['candidate_display','project_name','apply_status','contract_status']},
}
const billFields = Object.entries({
  plant:'発電所名', recipient:'請求先', scheduled:'予定日', status:'請求状況', amount:'金額（税込）', basis:'金額区分',
  issued:'発行日', received:'入金日', method:'請求方法', year:'対象年', round:'対象回', id:'請求回ID',
  start:'保守期間開始', end:'保守期間終了', period:'保守期間の確認', projectId:'発電所ID', recipientId:'請求先ID',
  planned:'予定額（税込）', frozen:'確定額（税込）', note:'備考',
}).map(([key,label])=>({key,label}))

export function defaults(keys: string[]): Selection {
  return Object.fromEntries(keys.map(k=>[k,Object.fromEntries(targets[k].fields.map(f=>[f,true]))]))
}

// Computed display fields are opt-in. Never expand the JSON allowlist.
export function csvTables(keys: string[]) {
  return keys.map(key => {
    if (key === 'amounts') return { key, label: targets[key].label, fields: amountFields }
    if (key === 'billing_units') return { key, label: targets[key].label, fields: billFields }
    const table = EXPORT_FIELD_DEFS.find(t => t.key === key)!
    const fields = table.fields.map(f => {
      if (f.key === 'id') return { ...f, label: table.label + 'ID' }
      if (key === 'customers' && f.key === 'name') return { ...f, label: '氏名・担当者名' }
      if (key === 'prospects' && f.key === 'customer_name') return { ...f, label: '見込み登録時の氏名' }
      if (key === 'projects' && f.key === 'plant_name') return { ...f, label: '発電所名（登録値）' }
      if (f.key === 'maintenance_start_date') return { ...f, label: '保守契約開始日' }
      if (key === 'prospects' && f.key === 'project_name') return { ...f, label: '見込み発電所名' }
      if (key === 'projects' && f.key === 'customer_id') return { ...f, label: '発電所の顧客ID' }
      if (key === 'contracts' && f.key === 'project_id') return { ...f, label: '契約の発電所ID' }
      if (f.key === 'project_id' || f.key === 'contract_id') return { ...f, label: table.label + 'の' + f.label }
      return f
    })
    if (key === 'projects' || key === 'contracts') fields.push({ key: 'archive_status', label: table.label + 'の保管区分' })
    if (key === 'projects') fields.unshift({ key: 'plant_display', label: '発電所名' })
    if (key === 'prospects') fields.unshift({ key: 'candidate_display', label: '見込み顧客名' })
    if (key === 'customers') fields.unshift({ key: 'display_name', label:
      keys.some(k=>['prospects','billing_units','annual_records','contracts'].includes(k)) ? '顧客名（発電所の現所有者）' : '顧客名' })
    return { ...table, fields }
  })
}

export function columnsFor(keys: string[], selection: Selection) {
  const selected = csvTables(keys).flatMap(t => t.fields.filter(f => selection[t.key]?.[f.key] === true)
    .map(f => ({ ...f, table: t.key, group: t.label })))
  const columns = selected.filter(c=>{
    if (c.key === 'plant') {
      if (keys.includes('projects') && selection.projects?.plant_display) return false
      return c.table !== 'amounts' || !keys.includes('billing_units') || !selection.billing_units?.plant
    }
    if (c.table === 'amounts' && c.key === 'owner') return !keys.includes('customers') || !selection.customers?.display_name
    return true
  })
  const priority = ['plant_display', 'grid_id', 'site_address', 'display_name', 'phone', 'candidate_display']
  const rank = (key: string) => priority.includes(key) ? priority.indexOf(key) : priority.length
  return columns.sort((a,b) => rank(a.key) - rank(b.key)).map(c => ({
    ...c, label: columns.some(other => other !== c && other.label === c.label) ? c.group + 'の' + c.label : c.label,
  }))
}

function index(rows: Row[]) {
  const map = new Map<unknown, Row>()
  for (const row of rows) {
    if (row.id == null || row.id === '') continue
    if (map.has(row.id)) throw Error('同じIDが複数あります。出力対象のデータを確認してください。')
    map.set(row.id, row)
  }
  return map
}

type Source = ExportData & { billing_units?: Row[]; project_management_events?: Row[] }
const details = ['amounts','billing_units','annual_records','maintenance_responses','periodic_maintenance','prospects']
export function rowUnit(keys: string[]) {
  const types = keys.filter(k=>details.includes(k) || k === 'contracts')
  if (types.length > 1) return '種類別に1件1行'
  if (types[0] === 'amounts') return '発電所ごとに1行'
  if (types[0] === 'billing_units') return '保存済みの請求ごとに1行'
  return (targets[types[0] ?? keys[0]]?.label ?? '') + 'ごとに1行'
}

// Emit each independent detail once. Only the stored contract ID can attach a bill
// to a contract. Never pair sibling histories by project, name, position or date.
function records(data: Source, keys: string[], asOf?:string) {
  const has = (key:string) => keys.includes(key)
  if (has('annual_records') && data.version === 2) throw Error('出力する情報で「請求」を選んでください。')
  for (const key of keys) {
    if (key === 'amounts') continue
    if (!Array.isArray(data[key as keyof Source])) throw Error('対象データを取得できませんでした。')
  }
  const owners = index(data.customers)
  const plants = index(data.projects)
  const contracts = index(data.contracts)
  const rows: {kind:string; record:Records}[] = []
  const used = new Set<Row>()
  function add(kind:string, record:Records, project?: Row, contract?: Row) {
    const customer = owners.get(project?.customer_id)
    if (contract) used.add(contract)
    if (project) used.add(project)
    if (customer) used.add(customer)
    rows.push({kind,record:{projects:project, customers:customer, contracts:contract, ...record}})
  }
  if (has('billing_units')) for (const raw of data.billing_units!) {
    const unit = billingUnitFromStorage(raw)
    if (unit.removedAt) continue
    const contract = contracts.get(raw.contract_id)
    const recipient = owners.get(unit.recipientId)
    const billing_units = {
      plant:plants.get(unit.projectId)?.plant_name || plants.get(unit.projectId)?.project_name || '発電所ID '+unit.projectId,
      projectId:unit.projectId, recipientId:unit.recipientId, period:unit.periodStart && unit.periodEnd?'保存済み':'要確認',
      planned:unit.plannedAmount, frozen:unit.frozenAmount, note:unit.planNote,
      id:unit.id, recipient:recipient ? displayName(recipient) : '請求先要確認',
      scheduled:unit.scheduledDate, issued:unit.issuedOn, received:unit.receivedOn,
      method:unit.method, year:unit.serviceYear, round:unit.roundLabel,
      start:unit.periodStart, end:unit.periodEnd, status:billingUnitStatusLabel(unit), ...resolveUnitAmount(unit),
    }
    add('billing_units',{billing_units},plants.get(unit.projectId),
      contract?.project_id === unit.projectId ? contract : undefined)
  }
  if (has('annual_records')) for (const r of data.annual_records) {
    const contract = contracts.get(r.contract_id)
    add('annual_records',{annual_records:r},plants.get(contract?.project_id),contract)
  }
  for (const key of ['maintenance_responses','periodic_maintenance'] as const) {
    if (has(key)) for (const r of data[key]) add(key,{[key]:r},plants.get(r.project_id))
  }
  if (has('prospects')) for (const r of data.prospects) {
    const id = r.ownership_project_id ?? r.new_project_id
    const candidate = owners.get(r.ownership_project_id != null ? r.candidate_customer_id : r.converted_customer_id)
    const conflict = r.ownership_project_id != null && r.new_project_id != null && r.ownership_project_id !== r.new_project_id
    add('prospects',{prospects:r,candidate},conflict ? undefined : plants.get(id))
  }
  if (has('amounts')) {
    const read = amountReader(data.contracts, data.project_management_events ?? [], asOf)
    for (const p of data.projects) {
      const owner = owners.get(p.customer_id)
      const {contract, amounts} = read(p,owner ? displayName(owner) : '')
      add('amounts',{amounts},p,contract)
    }
  }
  if (has('contracts')) for (const c of data.contracts) {
    if (!used.has(c)) add('contracts',{},plants.get(c.project_id),c)
  }
  if (has('projects')) for (const p of data.projects) {
    if (!used.has(p)) add('projects',{},p)
  }
  if (has('customers')) for (const c of data.customers) {
    if (!used.has(c)) add('customers',{customers:c})
  }
  return rows
}

function readable(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'boolean') return value ? 'はい' : 'いいえ'
  if (Array.isArray(value)) return value.map(readable).join(' ／ ')
  if (typeof value === 'object') return Object.entries(value).map(([k,v]) => k + '：' + readable(v)).join('、')
  return String(value)
}

function displayName(r: Row) {
  return customerDisplayName({ name: String(r.name ?? ''), company_name: r.company_name as string | null,
    is_corporate: r.is_corporate as boolean | undefined })
}

function cell(value: unknown) {
  const text = readable(value)
  return typeof value !== 'number' && /^\s*[=+@\-＝＋＠－]/.test(text) ? "'" + text : text
}

function quote(text: string) {
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
}

export function exportGrid(data: Source, keys: string[], selection: Selection, limit = Infinity, asOf?:string) {
  const columns = columnsFor(keys, selection)
  if (!columns.length || keys.some(k=>!csvTables([k])[0].fields.some(f=>selection[k]?.[f.key]))) throw Error('各対象から列を選んでください。')
  const all = records(data, keys, asOf)
  const money = (c:typeof columns[number]) => c.table==='amounts' && sumKeys.has(c.key)
  const showType = (keys.length > 1 && keys.some(k=>details.includes(k))) || money(columns[0])
  const headers = columns.map(c=>c.label)
  if (showType) headers.unshift('種類')
  const rows = all.slice(0,limit).map(({record:row,kind}) => {
    const cells = columns.map(({table, key}) => {
      if (key==='plant' && table==='billing_units' && !row.billing_units && selection.amounts?.plant) return cell(row.amounts?.plant)
      const r = row[table]
      if (!r) return ''
      if (key === 'archive_status') return r.archived_at == null ? '通常' : '保管済み'
      if (key === 'display_name') return cell(displayName(r))
      if (key === 'plant_display') return cell(r.plant_name || r.project_name)
      if (key === 'candidate_display') {
        if (row.candidate) return cell(displayName(row.candidate))
        if (r.ownership_project_id != null && r.candidate_customer_id == null) return '引継ぎ先未定'
        if (r.new_project_id != null && r.converted_customer_id == null) return '顧客未定'
        return cell(r.customer_name)
      }
      return cell(r[key])
    })
    if (showType) cells.unshift(targets[kind].label)
    return cells
  })
  const footer = columns.some(money) ? columns.map(c=>money(c)
    ? String(all.reduce((total,r)=>total+Number(r.record.amounts?.[c.key] ?? 0),0)) : '') : null
  if (footer) {
    if (showType) footer.unshift('')
    footer[0]='合計'
  }
  return {headers,rows,total:all.length,footer,columns,showType}
}

export function tableCsv(data: Source, keys: string[], selection: Selection, asOf?:string) {
  const { headers, rows, footer, columns, showType } = exportGrid(data, keys, selection, Infinity, asOf)
  if (footer) {
    // Only generate formulas from known column positions. Never interpolate source text.
    const offset = Number(showType)
    const position = (key:string) => columns.findIndex(c=>c.table==='amounts' && c.key===key)
    const annual = position('annual')
    const start = position(feeKeys[0])
    if (annual>=0 && start>=0 && feeKeys.every((key,i)=>position(key)===start+i)) {
      const first = colLetter(start+offset), last = colLetter(start+offset+feeKeys.length-1)
      rows.forEach((row,i)=>{
        if (row[annual+offset] !== '') row[annual+offset]='=SUM('+first+(i+2)+':'+last+(i+2)+')'
      })
    }
    if (rows.length) columns.forEach((c,i)=>{
      if (c.table !== 'amounts' || !sumKeys.has(c.key)) return
      const letter = colLetter(i+offset)
      footer[i+offset]='=SUM('+letter+'2:'+letter+(rows.length+1)+')'
    })
    rows.push(footer)
  }
  return [headers,...rows].map(row=>row.map(quote).join(',')).join('\r\n')
}

// Only fictional rows are used until the operator explicitly requests a live preview.
export const exampleData: Source = {
  version:2, exported_at:'',
  customers:[{id:1,name:'見本 太郎',phone:'000-0000-0000'},{id:2,name:'見本 花子',phone:'000-0000-0001'}],
  projects:['東','西'].map((name,i)=>({id:i+1,plant_name:name+'発電所',grid_id:'DEMO00000'+i,
    customer_id:i+1,site_address:'見本町'+(i+1)+'丁目'})),
  contracts:[1,2].map(id=>({id,project_id:id,annual_maintenance_inc:id*55000,maintenance_start_date:'2026-04-01',billing_method:'請求書'})),
  billing_units:[1,2].map(id=>({id,project_id:id,contract_id:id,recipient_customer_id:id,collection_method:'invoice',
    service_year:2026,round_number:1,service_month:null,scheduled_date:'2026-03-01',issued_on:null,received_on:null,
    payment_due_on:null,revision:0,lifecycle:'planned',planned_amount:55000*id,frozen_amount:null,frozen_at:null,frozen_line_items:null})),
  annual_records:[{year:2026,contract_id:1,status:'未発行'}],
  maintenance_responses:[{project_id:1,response_no:'例01',status:'完了',inquiry_date:'2026-05-01',situation:'点検依頼'}],
  periodic_maintenance:[{project_id:2,record_date:'2026-06-01',work_type:'除草',content:'敷地内'}],
  prospects:[{ownership_project_id:1,project_name:'東発電所',apply_status:'未',contract_status:'未'}],
}
