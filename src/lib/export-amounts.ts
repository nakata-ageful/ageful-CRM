import { annualBillableTotalInc } from './billing'
import {billingItemSummary} from './billing-item-selection'
import {managementBillingContract,managementEventFromStorage,managementActiveOn} from './management-lifecycle'
import type { Contract } from '../types'
/** 金額確認CSVの費目列（契約テーブルの金額カラムと対応） */
const fees = [
  { key: 'annual_maintenance_inc', label: '年次保守料（税込）' },
  { key: 'land_cost_monthly', label: '土地賃料（年間）' },
  { key: 'insurance_fee', label: '火災保険料' },
  { key: 'local_association_fee', label: '自治会費' },
  { key: 'communication_fee', label: '通信費' },
  { key: 'other_fee', label: 'その他費用' },
] as const

/** 列インデックス（0始まり）を Excel の列名（A, B, ... Z, AA...）に変換 */
export function colLetter(idx: number): string {
  let s = ''
  let n = idx + 1
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) }
  return s
}

type Row = Record<string, unknown>
const flags = billingItemSummary(null).items.map(i => ({key:'flag_'+i.key,label:i.label+'：自社請求対象'}))
export const amountFields = [
  {key:'plant',label:'発電所名'}, {key:'owner',label:'顧客名'},
  {key:'company',label:'受託会社'}, {key:'method',label:'請求方法'}, ...fees,
  {key:'annual',label:'記録額の年間合計（全費目）'},
  {key:'billable',label:'自社請求対象額（費目合計・手数料／個別金額除く）'},
  ...flags, {key:'excluded',label:'対象外の記録額（年間）'}, {key:'warning',label:'請求設定の注意'},
  {key:'management',label:'管理状況（出力基準日現在）'}, {key:'date',label:'出力基準日'},
]
export const feeKeys: string[] = fees.map(f=>f.key)
export const sumKeys = new Set([...feeKeys,'annual','billable','excluded'])

export function amountReader(contracts: Row[], events: Row[], asOf?:string) {
  const now = new Date()
  const date = asOf ?? [now.getFullYear(), now.getMonth()+1, now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  const history = events.map(managementEventFromStorage)
  const byPlant = new Map<unknown,Row[]>()
  for (const c of contracts) {
    if (c.project_id == null || c.project_id === '') continue
    const group = byPlant.get(c.project_id) ?? []
    group.push(c)
    byPlant.set(c.project_id,group)
  }
  return (p:Row, owner:string) => {
    const candidates = byPlant.get(p.id) ?? []
    const active = candidates.filter(c=>c.archived_at == null)
    const matches = active.length ? active : candidates
    if (matches.length > 1) throw Error('発電所ID '+p.id+' の契約が複数あり、年間額を特定できません。「契約」で内容を確認してください。')
    const contract = matches[0]
    const con = contract as unknown as Contract | undefined
    const effective = con && managementBillingContract(con,history,date)
    const summary = billingItemSummary(effective)
    const amounts = fees.map(f=>Number(contract?.[f.key] ?? 0))
    if (!amounts.every(Number.isFinite)) throw Error('契約の金額を確認してください。')
    const id = p.id as number
    return {contract, amounts:{
      plant:p.plant_name || p.project_name, owner, company:con?.maintenance_contractor, method:con?.billing_method,
      ...Object.fromEntries(fees.map((f,i)=>[f.key,amounts[i]])),
      annual:amounts.reduce((a,b)=>a+b,0), billable:effective ? annualBillableTotalInc(effective) : 0,
      ...Object.fromEntries(summary.items.map(i=>['flag_'+i.key,con?(i.included?'対象':'対象外（記録のみ）'):'契約未登録'])),
      excluded:summary.excludedTotal,
      warning:[p.archived_at!=null && '保管済み発電所',contract?.archived_at!=null && '保管済み契約',
        summary.hasOverrides && '各回・各月の個別金額あり',summary.hasFees && '手数料設定あり',
        '契約条件の集計であり請求・入金実績ではありません'].filter(Boolean).join('／'),
      management:!managementActiveOn(history,id,'all',date)?'全取引終了':!managementActiveOn(history,id,'maintenance',date)?'保守終了（他費目は継続可）':'継続中',date,
    }}
  }
}
