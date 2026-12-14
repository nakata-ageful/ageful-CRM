import type { ExportData } from './actions'
import { EXPORT_FIELD_DEFS } from './export-fields'
import { managementActiveOn, managementEventFromStorage } from './management-lifecycle'
import { isBillingDate } from './billing-unit'

type Row = Record<string, unknown>
type Fields = Record<string, Record<string, boolean>>

/** Never copy the backup envelope: the runtime may append unrelated tables without notice. */
export function selectedJson(data: ExportData, selection: Fields) {
  const output: Record<string, unknown> = { version: data.version, exported_at: data.exported_at }
  for (const table of EXPORT_FIELD_DEFS) {
    const keys = table.fields.filter(f => selection[table.key]?.[f.key] === true).map(f => f.key)
    if (!keys.length) continue
    const rows = data[table.key as keyof ExportData]
    if (!Array.isArray(rows)) throw Error(`${table.label}のデータを確認できません`)
    // Even when all visible fields are checked, rows can have additional internal columns.
    output[table.key] = rows.map(row =>
      Object.fromEntries(keys.filter(k => Object.hasOwn(row, k)).map(k => [k, row[k]])))
  }
  return output
}

type Status = 'contracted_weeding' | 'contracted_other' | 'existing_customer'
  | 'in_discussion' | 'ended' | 'review'

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isActive(row: Row) {
  if (row.archived_at == null) {
    if (row.canonical_project_id != null || row.canonical_contract_id != null) throw Error('保管先の指定を確認してください')
    return true
  }
  if (typeof row.archived_at !== 'string' || !Number.isFinite(Date.parse(row.archived_at))) {
    throw Error('保管日時を確認できません')
  }
  return false
}

function plan(value: unknown) {
  if (value == null || value === '' || value === 'なし') return false
  return typeof value === 'string' && /^(年[1-4]回|無制限)$/.test(value) ? true : null
}

/** The sales app uses this for suppression only, never as authority to resume mailing. */
export function crmExclusions(data: ExportData & { project_management_events?: Row[] }) {
  if (data.version !== 2 || !Array.isArray(data.project_management_events)
    || !Array.isArray(data.projects) || !Array.isArray(data.contracts)
    || typeof data.exported_at !== 'string' || !Number.isFinite(Date.parse(data.exported_at))) {
    throw Error('管理履歴を含む最新の発電所データを取得できません。再読み込みしてください。')
  }
  const exportedAt = new Date(data.exported_at).toISOString()
  const today = new Date(Date.parse(exportedAt) + 9 * 3600_000).toISOString().slice(0, 10)
  const events = data.project_management_events.map(managementEventFromStorage)
  const projectIds = new Set<number>()
  const contracts = new Map<number, Row[]>()
  for (const p of data.projects) {
    if (!validId(p.id) || projectIds.has(p.id)) throw Error('発電所IDに欠落または重複があります')
    projectIds.add(p.id)
  }
  for (const c of data.contracts) {
    if (!isActive(c)) continue
    if (!validId(c.project_id) || !projectIds.has(c.project_id)) throw Error('契約の参照先を確認できません')
    const list = contracts.get(c.project_id) ?? []
    list.push(c)
    contracts.set(c.project_id, list)
  }

  function status(p: Row, id: number): Status {
    // Respect the same inclusive end date and immediate restart as the billing view.
    if (!managementActiveOn(events, id, 'all', today)) return 'ended'
    if (!managementActiveOn(events, id, 'maintenance', today) || p.owner_unconfirmed_on) return 'review'
    const list = contracts.get(id) ?? []
    if (list.length > 1) return 'review'
    const c = list[0] ?? {}
    const plans = [c.plan_weeding, c.plan_inspection, c.plan_emergency].map(plan)
    const dates = [c.maintenance_contract_date, c.maintenance_start_date].filter(d => d != null && d !== '')
    if (plans.includes(null) || dates.some(d => typeof d !== 'string' || !isBillingDate(d) || d > today)) return 'review'
    if (p.customer_pending === true) {
      return p.customer_id == null && !plans.some(Boolean) && !dates.length ? 'in_discussion' : 'review'
    }
    if (!validId(p.customer_id)) return 'review'
    if (plans[0]) return 'contracted_weeding'
    if (plans[1] || plans[2] || dates.length) return 'contracted_other'
    return 'existing_customer'
  }

  const records = data.projects.filter(isActive).map(p => {
    const id = p.id as number
    const raw = typeof p.grid_id === 'string' ? p.grid_id.normalize('NFKC').trim().toUpperCase() : ''
    const equipmentId = /^[A-Z0-9]{10}$/.test(raw) ? raw : null
    const malformed = equipmentId === null && p.grid_id != null && p.grid_id !== ''
    return { crmProjectId: String(id), equipmentId, crmSalesStatus: malformed ? 'review' : status(p, id) }
  })
  if (!records.length) throw Error('出力できる発電所がありません')
  return { schema: 'ageful.crm-exclusions.v1', exportedAt, records }
}
