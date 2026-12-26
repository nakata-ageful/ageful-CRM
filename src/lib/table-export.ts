import type { ExportData } from './actions'
import { EXPORT_FIELD_DEFS } from './export-fields'
import { customerDisplayName } from './customer-search'

type Row = Record<string, unknown>
type Records = Partial<Record<string, Row>>
type Selection = Record<string, Record<string, boolean>>
type Target = { label: string; scope: string; columns: Record<string, string[]> }
const plant = ['plant_display', 'grid_id', 'id', 'archive_status']
const owner = ['display_name']
const agreement = ['id', 'archive_status', 'maintenance_start_date', 'billing_method', 'plan_weeding', 'plan_inspection']
export const targets: Record<string, Target> = {
  projects: { label: '発電所', scope: '発電所ごとに1行', columns: {
    projects: [...plant, 'site_prefecture', 'site_address', 'google_coordinates', 'power_supply_start_date'], customers: owner } },
  customers: { label: '顧客', scope: '顧客ごとに1行', columns: {
    customers: [...owner, 'id', 'phone', 'email', 'postal_code', 'address'] } },
  contracts: { label: '契約', scope: '契約ごとに1行', columns: { contracts: [...agreement, 'project_id'], projects: plant, customers: owner } },
  combined: { label: '発電所・顧客・契約', scope: '契約ごとに1行。契約のない発電所、発電所のない顧客も各1行', columns: {
    projects: [...plant, 'site_address'], customers: [...owner, 'id'], contracts: [...agreement, 'project_id'] } },
  prospects: { label: '見込み', scope: '見込みごとに1行。購入候補と現在の所有者は別の列に表示', columns: {
    prospects: ['id','candidate_display','project_name','apply_status','contract_status','loan_company'], projects: plant, customers: owner } },
  maintenance_responses: { label: '保守対応', scope: '対応ごとに1行', columns: {
    maintenance_responses: ['response_no','inquiry_date','status','situation','response_content'], projects: plant, customers: owner } },
  periodic_maintenance: { label: '定期保守', scope: '保守記録ごとに1行', columns: {
    periodic_maintenance: ['record_date','work_type','content','status'], projects: plant, customers: owner } },
  annual_records: { label: '請求記録', scope: '請求記録ごとに1行', columns: {
    annual_records: ['year','billing_date','received_date','status'], contracts: ['id'], projects: plant, customers: owner } },
}

// CSV-only display columns are explicit choices. Keep the JSON allowlist unchanged.
export function csvTables(target: string) {
  return Object.keys(targets[target].columns).map(key => {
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
      ['customers','projects'].includes(target) ? '顧客名' : '現在の所有者名' })
    return { ...table, fields }
  })
}

export function defaults(target: string): Selection {
  return Object.fromEntries(Object.entries(targets[target].columns).map(([key, fields]) =>
    [key, Object.fromEntries(fields.map(f => [f, true]))]))
}

export function columnsFor(target: string, selection: Selection) {
  const columns = csvTables(target).flatMap(t => t.fields.filter(f => selection[t.key]?.[f.key] === true)
    .map(f => ({ ...f, table: t.key, group: t.label })))
  const priority = ['plant_display', 'grid_id', 'display_name', 'candidate_display']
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

function records(data: ExportData, target: string): Records[] {
  for (const key of Object.keys(targets[target].columns)) {
    if (!Array.isArray(data[key as keyof ExportData])) throw Error('対象データを取得できませんでした。')
  }
  if (target === 'customers') return data.customers.map(customers => ({ customers }))
  const owners = index(data.customers)
  const plantRow = (projects?: Row) => ({ projects, customers: owners.get(projects?.customer_id) })
  if (target === 'projects') return data.projects.map(plantRow)
  const plants = index(data.projects)
  const contractRow = (contracts?: Row) => ({ contracts, ...plantRow(plants.get(contracts?.project_id)) })
  if (target === 'contracts') return data.contracts.map(contractRow)
  if (target === 'combined') {
    const rows: Records[] = data.contracts.map(contractRow)
    const linked = new Set(rows.map(r => r.projects))
    for (const p of data.projects) if (!linked.has(p)) rows.push(plantRow(p))
    const used = new Set(rows.map(r => r.customers))
    for (const customers of data.customers) if (!used.has(customers)) rows.push({ customers })
    return rows
  }
  if (target === 'annual_records') {
    const contracts = index(data.contracts)
    return data.annual_records.map(r => ({ annual_records: r, ...contractRow(contracts.get(r.contract_id)) }))
  }
  if (target === 'prospects') return data.prospects.map(r => {
    const id = r.ownership_project_id ?? r.new_project_id
    const candidate = owners.get(r.ownership_project_id != null ? r.candidate_customer_id : r.converted_customer_id)
    if (r.ownership_project_id != null && r.new_project_id != null && r.ownership_project_id !== r.new_project_id)
      return { candidate, prospects: r }
    return { candidate, prospects: r, ...plantRow(plants.get(id)) }
  })
  if (target !== 'periodic_maintenance' && target !== 'maintenance_responses') throw Error('出力対象を選んでください。')
  return data[target]
    .map(r => ({ [target]: r, ...plantRow(plants.get(r.project_id)) }))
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
  let text = readable(value)
  if (typeof value !== 'number' && /^\s*[=+@\-＝＋＠－]/.test(text)) text = "'" + text
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
}

export function tableCsv(data: ExportData, target: string, selection: Selection) {
  if (data.version === 2 && target === 'annual_records') throw Error('各回の請求CSVをご利用ください。')
  const columns = columnsFor(target, selection)
  if (!columns.length) throw Error('列を選んでください。')
  const lines = records(data, target).map(row => columns.map(({table, key}) => {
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
  }).join(','))
  return [columns.map(c => cell(c.label)).join(','), ...lines].join('\r\n')
}
