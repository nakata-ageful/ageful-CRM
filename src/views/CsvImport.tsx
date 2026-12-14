import { crmExclusions, selectedJson } from '../lib/outbound-export'
import {customerDisplayName} from '../lib/customer-search'
import { useRef, useState } from 'react'
import type { CsvImportRow, BillingImportRow } from '../types'
import { bulkImportProjects, exportAllData, restoreAllData } from '../lib/actions'
import { useToast } from '../components/Toast'
import { EXPORT_FIELD_DEFS, type ExportFieldDef } from '../lib/export-fields'
import { annualBillableTotalInc } from '../lib/billing'
import {billingItemSummary} from '../lib/billing-item-selection'
import {managementBillingContract,managementEventFromStorage,managementActiveOn} from '../lib/management-lifecycle'
import type { Contract } from '../types'
import { hasSupabaseEnv } from '../lib/supabase'
import { RESTORE_DISABLED_MESSAGE } from '../lib/restore-safety'
import { billingRuntimeEnabled } from '../lib/billing-runtime'
import {buildBillingUnitCsv,downloadBillingUnitCsv} from '../lib/billing-unit-csv'
import {billingUnitFromStorage} from '../lib/billing-unit-storage'

/** 金額確認CSVの費目列（契約テーブルの金額カラムと対応） */
const KINGAKU_COLS = [
  { key: 'annual_maintenance_inc', label: '年次保守料（税込）' },
  { key: 'land_cost_monthly', label: '土地賃料（年間）' },
  { key: 'insurance_fee', label: '火災保険料' },
  { key: 'local_association_fee', label: '自治会費' },
  { key: 'communication_fee', label: '通信費' },
  { key: 'other_fee', label: 'その他費用' },
] as const

/** 列インデックス（0始まり）を Excel の列名（A, B, ... Z, AA...）に変換 */
function colLetter(idx: number): string {
  let s = ''
  let n = idx + 1
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) }
  return s
}

/**
 * 金額確認CSV: 1行=1発電所、列=費目。最下行に費目ごとの合計、右端に発電所ごとの合計。
 * 合計セルは Excel の数式（=SUM(...)）で出力し、開いた側で再計算できるようにする。
 * 「年間総額（請求対象のみ）」はアプリの請求計算と同じ値（請求対象フラグ考慮）。
 */
function buildKingakuCsv(tables: Record<string, Record<string, unknown>[]>, asOf?:string): string {
  const now=new Date(),date=asOf??`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`
  const managementEvents=(tables.project_management_events??[]).map(managementEventFromStorage)
  const customersById = new Map((tables.customers ?? []).map(c => [c.id as number, c]))
  const contractsByProject = new Map((tables.contracts ?? []).map(c => [c.project_id as number, c]))
  const fixedCols = ['発電所名', '顧客名', '受託会社', '請求方法']
  const header = [...fixedCols, ...KINGAKU_COLS.map(c => c.label), '記録額の年間合計（全費目）', '自社請求対象額（費目合計・手数料／個別金額除く）',
    ...billingItemSummary(null).items.map(i=>`${i.label}：自社請求対象`),'対象外の記録額（年間）','請求設定の注意','管理状況（出力基準日現在）','出力基準日']

  // 列位置（0始まり）。費目列は fixedCols の次から並ぶ
  const feeStart = fixedCols.length
  const feeEnd = feeStart + KINGAKU_COLS.length - 1
  const rowTotalCol = feeEnd + 1
  const billableCol = rowTotalCol + 1

  const dataRows: string[][] = (tables.projects ?? []).map((p, i) => {
    const excelRow = i + 2 // 1行目はヘッダー
    const cust = customersById.get(p.customer_id as number)
    const con = contractsByProject.get(p.id as number) as Contract | undefined
    const amounts = KINGAKU_COLS.map(c => Number((con as Record<string, unknown> | undefined)?.[c.key] ?? 0) || 0)
    const effective=con?managementBillingContract(con,managementEvents,date):undefined
    const billable = effective ? annualBillableTotalInc(effective) : 0
    const summary=billingItemSummary(effective)
    // 年間合計（全費目）は費目セルの数式で
    const rowTotalFormula = `=SUM(${colLetter(feeStart)}${excelRow}:${colLetter(feeEnd)}${excelRow})`
    return [
      String(p.plant_name ?? p.project_name ?? ''),
      cust?customerDisplayName({name:String(cust.name??''),company_name:cust.company_name as string|null,is_corporate:cust.is_corporate as boolean|undefined}):'',
      String(con?.maintenance_contractor ?? ''),
      String(con?.billing_method ?? ''),
      ...amounts.map(String),
      rowTotalFormula,
      String(billable),
      ...summary.items.map(i=>con?(i.included?'対象':'対象外（記録のみ）'):'契約未登録'),
      String(summary.excludedTotal),
      [summary.hasOverrides?'各回・各月の個別金額あり':null,summary.hasFees?'手数料設定あり':null,'契約条件の集計であり請求・入金実績ではありません'].filter(Boolean).join('／'),
      !managementActiveOn(managementEvents,p.id as number,'all',date)?'全取引終了':!managementActiveOn(managementEvents,p.id as number,'maintenance',date)?'保守終了（他費目は継続可）':'継続中',date,
    ]
  })

  // 合計行: 各金額列を列方向に合計する数式
  const lastDataRow = dataRows.length + 1 // データ最終行の Excel 行番号
  const totalRow: string[] = ['合計', '', '', '']
  for (let c = feeStart; c <= billableCol; c++) {
    totalRow.push(dataRows.length > 0 ? `=SUM(${colLetter(c)}2:${colLetter(c)}${lastDataRow})` : '0')
  }
  const flagCount=billingItemSummary(null).items.length,excludedColumn=colLetter(billableCol+flagCount+1)
  totalRow.push(...Array(flagCount).fill(''),dataRows.length>0?`=SUM(${excludedColumn}2:${excludedColumn}${lastDataRow})`:'0','','','')

  return [header, ...dataRows, totalRow].map(cols => cols.map(csvEscape).join(',')).join('\n')
}

import type { ExportData } from '../lib/actions'

type Props = {
  onReload: () => void
}

// CSV テンプレートの列定義（順序が重要）
const CSV_COLUMNS: { key: keyof CsvImportRow; label: string; required?: boolean }[] = [
  { key: 'customer_name',           label: '顧客名',             required: true },
  { key: 'company_name',            label: '会社名' },
  { key: 'email',                   label: 'メール' },
  { key: 'phone',                   label: '電話番号' },
  { key: 'postal_code',             label: '顧客郵便番号' },
  { key: 'customer_address',        label: '顧客住所' },
  { key: 'project_name',            label: '案件名',             required: true },
  { key: 'project_number',          label: '案件番号' },
  { key: 'key_number',              label: 'カギNo' },
  { key: 'site_address',            label: '設置住所' },
  { key: 'handover_date',           label: '引渡日' },
  { key: 'power_change_date',       label: '電力変更日' },
  { key: 'grid_id',                 label: '系統ID' },
  { key: 'grid_certified_at',       label: '系統認定日' },
  { key: 'fit_period',              label: 'FIT期間_年' },
  { key: 'power_supply_start_date', label: '給電開始日' },
  { key: 'fit_end_date',            label: 'FIT満了日' },
  { key: 'generation_point_id',     label: '発電地点特定番号' },
  { key: 'customer_number',         label: 'お客さま番号' },
  { key: 'sales_company',           label: '販売会社' },
  { key: 'referrer',                label: '紹介者' },
  { key: 'sales_price',             label: '販売価格' },
  { key: 'reference_price',         label: '価格参照' },
  { key: 'land_cost',               label: '土地代' },
  { key: 'amuras_member_no',        label: 'アプラス会員番号' },
  { key: 'monitoring_system',       label: '遠隔監視システム' },
  { key: 'notes',                   label: '備考' },
  { key: 'panel_kw',                label: 'パネルkW' },
  { key: 'panel_count',             label: 'パネル枚数' },
  { key: 'panel_manufacturer',      label: 'パネルメーカー' },
  { key: 'panel_model',             label: 'パネル型番' },
  { key: 'pcs_kw',                  label: 'パワコンkW' },
  { key: 'pcs_count',               label: 'パワコン台数' },
  { key: 'pcs_manufacturer',        label: 'パワコンメーカー' },
  { key: 'pcs_model',               label: 'パワコン型番' },
  { key: 'latitude',                label: '緯度' },
  { key: 'longitude',               label: '経度' },
]

const LABEL_TO_KEY: Record<string, keyof CsvImportRow> = Object.fromEntries(
  CSV_COLUMNS.map(c => [c.label, c.key])
)

// ── レガシー形式（エイジフル既存CSV）用ユーティリティ ─────────────────────────

function isCorporateName(name: string): boolean {
  return /[㈱㈲]|株式|有限|合同|\(株\)|\(有\)|（株）|（有）/.test(name)
}

function cleanNumStr(v: string): string {
  // " 28,000,000 " → "28000000"
  return v.replace(/[,\s¥￥]/g, '').replace(/[^\d.-]/g, '')
}

function parseCoords(v: string): { lat: string; lng: string } {
  const m = v.match(/([\d.]+)\s*,\s*([\d.]+)/)
  return m ? { lat: m[1], lng: m[2] } : { lat: '', lng: '' }
}

function parsePanelCount(desc: string): string {
  // "255w・180枚" → "180"
  const m = desc.match(/(\d+)\s*枚/)
  return m ? m[1] : ''
}

function parsePcsCount(desc: string): string {
  // "10.0kw・5台" → "5"
  const m = desc.match(/(\d+)\s*台/)
  return m ? m[1] : ''
}

function parseFitNum(v: string): string {
  // "36円" → "36", "21年" → "21"
  return v.replace(/[^\d.]/g, '')
}

/** レガシー形式（2行ヘッダー）を検出する */
function detectLegacyFormat(text: string): boolean {
  const rows = parseCsvToRows(text.replace(/^\uFEFF/, ''))
  const firstRow = rows[0] ?? []
  return firstRow[0]?.trim() === '案件名'
}

/** 全体シート形式（エイジフル低圧一覧）を検出する */
function detectZentaiFormat(text: string): boolean {
  const rows = parseCsvToRows(text.replace(/^\uFEFF/, '')).slice(0, 30)
  for (const cols of rows) {
    const head = cols.map(c => c.trim())
    if (head[0]?.startsWith('顧客メイン')) return true
    // 列ヘッダー行: col0=案件No かつ col1=案件名 かつ col2=顧客名
    if (head[0] === '案件No' && head[1] === '案件名' && head[2] === '顧客名') return true
    // 案件No無し変形: col0=案件名 かつ col1=顧客名 かつ col2=E-mail（シート10形式）
    if (head[0] === '案件名' && head[1] === '顧客名' && head[2] === 'E-mail') return true
  }
  return false
}

/**
 * レガシー形式CSVパーサー
 * エイジフル既存データ（2行ヘッダー）に対応
 *
 * 列マッピング:
 *   0=案件名, 1=顧客名, 2=email, 3=電話, 4=顧客郵便番号, 5=顧客住所
 *   6=発電所名(省略可), 7=発電所郵便番号(無視), 8=都道府県, 9=市区町村以降
 *   10=座標, 11=パネルkW, 12=パネル説明(枚数パース), 13=パネルメーカー, 14=パネル型番
 *   15=パワコンkW, 16=パワコン説明(台数パース), 17=パワコンメーカー, 18=パワコン型番
 *   19=経産ID, 20=経産認定日, 21=FIT, 22=需給開始日, 23=お客さま番号, 24=受電地点番号
 *   25=遠隔監視, 31=販売会社, 32=紹介者, 34=引渡日
 *   36=販売価格, 37=価格備考, 38=土地代, 44=カギNo, 45=備考, 46=アプラス会員番号
 *   54-57=パネルkW/メーカー/パワコンkW/メーカー(col11が空の場合フォールバック)
 */
function parseLegacyCsv(text: string): { rows: CsvImportRow[]; errors: string[] } {
  const allRows = parseCsvToRows(text.replace(/^\uFEFF/, '')).filter(r => r.some(c => c.trim() !== ''))
  if (allRows.length < 3) return { rows: [], errors: ['データが不足しています（ヘッダー2行 + データ1行以上必要）'] }

  const errors: string[] = []
  const rows: CsvImportRow[] = []

  // 先頭2行はヘッダー（スキップ）
  for (let i = 2; i < allRows.length; i++) {
    const cols = allRows[i]

    const projectName = cols[0]?.trim() ?? ''
    const customerName = cols[1]?.trim() ?? ''

    // 座標パース
    const { lat, lng } = parseCoords(cols[10]?.trim() ?? '')

    // パネル/パワコンデータ（col11-18優先、空の場合はcol54-57フォールバック）
    let panelKw = cols[11]?.trim() ?? ''
    const panelDesc = cols[12]?.trim() ?? ''
    let panelMfr = cols[13]?.trim() ?? ''
    let panelModel = cols[14]?.trim() ?? ''
    let pcsKw = cols[15]?.trim() ?? ''
    const pcsDesc = cols[16]?.trim() ?? ''
    let pcsMfr = cols[17]?.trim() ?? ''
    const pcsModel = cols[18]?.trim() ?? ''

    // col11が空の場合、末尾パネル列（54〜57）を使う
    if (!panelKw && cols.length >= 55) {
      panelKw = cols[54]?.trim() ?? ''
      panelMfr = panelMfr || (cols[55]?.trim() ?? '')
      pcsKw = cols[56]?.trim() ?? ''
      pcsMfr = pcsMfr || (cols[57]?.trim() ?? '')
    }

    // 設置住所 = 都道府県 + 市区町村以降
    const prefecture = cols[8]?.trim() ?? ''
    const cityStreet = cols[9]?.trim() ?? ''
    const siteAddress = [prefecture, cityStreet].filter(Boolean).join('')

    const row: CsvImportRow = {
      customer_name: customerName,
      company_name: isCorporateName(customerName) ? customerName : '',
      email: cols[2]?.trim() ?? '',
      phone: cols[3]?.trim() ?? '',
      postal_code: cols[4]?.trim() ?? '',
      customer_address: cols[5]?.trim() ?? '',
      project_name: projectName,
      project_number: '',
      key_number: cols[44]?.trim() ?? '',
      site_address: siteAddress,
      grid_id: cols[19]?.trim() ?? '',
      grid_certified_at: cols[20]?.trim() ?? '',
      fit_period: parseFitNum(cols[21]?.trim() ?? ''),
      power_supply_start_date: cols[22]?.trim() ?? '',
      fit_end_date: '',
      generation_point_id: cols[24]?.trim() ?? '',
      customer_number: cols[23]?.trim() ?? '',
      handover_date: cols[34]?.trim() ?? '',
      sales_company: cols[31]?.trim() ?? '',
      referrer: cols[32]?.trim() ?? '',
      sales_price: cleanNumStr(cols[36]?.trim() ?? ''),
      reference_price: cleanNumStr(cols[37]?.trim() ?? ''),
      land_cost: cleanNumStr(cols[38]?.trim() ?? ''),
      amuras_member_no: cols[46]?.trim() ?? '',
      monitoring_system: cols[25]?.trim() ?? '',
      notes: cols[45]?.trim() ?? '',
      power_change_date: '',
      latitude: lat,
      longitude: lng,
      panel_kw: panelKw,
      panel_count: parsePanelCount(panelDesc),
      panel_manufacturer: panelMfr,
      panel_model: panelModel,
      pcs_kw: pcsKw,
      pcs_count: parsePcsCount(pcsDesc),
      pcs_manufacturer: pcsMfr,
      pcs_model: pcsModel,
    }

    rows.push(row)
  }

  return { rows, errors }
}

// ── 全体シート形式パーサー ────────────────────────────────────────────────────
//
// 列マッピング（行インデックス11以降がデータ）:
//   0=案件No, 1=案件名, 2=顧客名, 3=E-mail, 4=電話番号, 5=郵便番号(顧客), 6=住所(顧客)
//   7=発電所名, 8=郵便番号(発電所), 9=都道府県, 10=住所(市区町村以降), 11=座標
//   12=パネルkW, 13=パネル説明, 14=パネルメーカー, 15=パネル型番
//   16=PCS kW, 17=PCS説明, 18=PCSメーカー, 19=PCS型番
//   20=経産ID, 21=経産認定日, 22=FIT, 23=需給開始日, 24=お客さま番号
//   25=受電地点特定番号, 26=検針日, 27=遠隔監視, 28=ID, 29=PW, 30=4G対応
//   31=備考, 32=カギNo, 33=自治会, 34=旧所有者, 35=販売会社, 36=紹介者
//   37=電力変更日, 38=引渡日, 39=販売価格（税込）, 40=土地代
//   49=アプラス会員番号
//   53=請求方法, 55=請求金額（税別）, 56=請求金額（税込）
//   57=年間保守料（税別）, 58=年間保守料（税込）
//   70=保守開始日, 71=保守委託先, 72=委託料（税別）, 73=委託料（税込）, 74=委託開始日

function parseZentaiCsv(text: string): { rows: CsvImportRow[]; errors: string[] } {
  const allRows = parseCsvToRows(text.replace(/^\uFEFF/, ''))

  // 案件No列が無い変形フォーマット（col0=案件名, col1=顧客名）を検出
  // → 各行の先頭に空文字を追加して通常の全体シート形式と同じ列位置に揃える
  let noProjectNo = false
  for (let i = 0; i < Math.min(allRows.length, 30); i++) {
    const head = allRows[i].map(c => c.trim())
    if (head[0] === '案件名' && head[1] === '顧客名' && head[2] === 'E-mail') {
      noProjectNo = true
      break
    }
  }
  const rows0 = noProjectNo ? allRows.map(r => ['', ...r]) : allRows

  // 「案件No」「案件名」「顧客名」が並ぶ列ヘッダー行を探し、その次からデータ
  let headerRowIndex = -1
  for (let i = 0; i < Math.min(rows0.length, 30); i++) {
    const head = rows0[i].map(c => c.trim())
    if (head[0] === '案件No' && head[1] === '案件名' && head[2] === '顧客名') {
      headerRowIndex = i
      break
    }
    // 最初の5列に「案件No」か「案件名」か「顧客名」が含まれていればヘッダー行
    if (head.slice(0, 5).some(c => c === '案件No' || c === '案件名' || c === '顧客名')) {
      headerRowIndex = i
      break
    }
  }

  let startIndex = headerRowIndex >= 0 ? headerRowIndex + 1 : 11
  // サブヘッダー行（「顧客名」「E-mail」等の列名行）をスキップ
  if (startIndex < rows0.length) {
    const probe = rows0[startIndex].map(c => c.trim())
    if (probe[2] === '顧客名' || probe[3] === 'E-mail') {
      startIndex++
    }
  }
  const dataRows = rows0.slice(startIndex).filter(r => r.some(c => c.trim() !== ''))
  if (dataRows.length === 0) return { rows: [], errors: ['データ行がありません（ヘッダー行スキップ後）'] }

  const errors: string[] = []
  const rows: CsvImportRow[] = []

  for (let i = 0; i < dataRows.length; i++) {
    // 「ー」（全角ダッシュ）を空文字に変換
    const cols = dataRows[i].map(c => c.trim() === 'ー' ? '' : c)

    const projectName = cols[1]?.trim() ?? ''
    const customerName = cols[2]?.trim() ?? ''

    // 座標パース
    const { lat, lng } = parseCoords(cols[11]?.trim() ?? '')

    // 発電所住所 = 都道府県 + 市区町村以降
    const prefecture = cols[9]?.trim() ?? ''
    const cityStreet = cols[10]?.trim() ?? ''
    const siteAddress = [prefecture, cityStreet].filter(Boolean).join('')

    const row: CsvImportRow = {
      customer_name: customerName,
      company_name: isCorporateName(customerName) ? customerName : '',
      email: cols[3]?.trim() ?? '',
      phone: cols[4]?.trim() ?? '',
      postal_code: cols[5]?.trim() ?? '',
      customer_address: cols[6]?.trim() ?? '',
      project_name: projectName,
      project_number: cols[0]?.trim() ?? '',
      plant_name: cols[7]?.trim() ?? '',
      key_number: cols[32]?.trim() ?? '',
      site_address: siteAddress,
      grid_id: cols[20]?.trim() ?? '',
      grid_certified_at: cols[21]?.trim() ?? '',
      fit_period: parseFitNum(cols[22]?.trim() ?? ''),
      power_supply_start_date: cols[23]?.trim() ?? '',
      fit_end_date: '',
      generation_point_id: cols[25]?.trim() ?? '',
      customer_number: cols[24]?.trim() ?? '',
      handover_date: cols[38]?.trim() ?? '',
      power_change_date: cols[37]?.trim() ?? '',
      sales_company: cols[35]?.trim() ?? '',
      referrer: cols[36]?.trim() ?? '',
      sales_price: cleanNumStr(cols[39]?.trim() ?? ''),
      reference_price: '',
      land_cost: cleanNumStr(cols[40]?.trim() ?? ''),
      amuras_member_no: cols[49]?.trim() ?? '',
      monitoring_system: cols[27]?.trim() ?? '',
      // col31=備考, col41=価格備考, col42=土地関連, col43=経産関連, col44=電力関連, col76=（案件の）備考
      notes: [cols[31]?.trim(), cols[41]?.trim(), cols[42]?.trim(), cols[43]?.trim(), cols[44]?.trim(), cols[76]?.trim()].filter(Boolean).join('\n'),
      latitude: lat,
      longitude: lng,
      panel_kw: cols[12]?.trim() ?? '',
      panel_count: parsePanelCount(cols[13]?.trim() ?? ''),
      panel_manufacturer: cols[14]?.trim() ?? '',
      panel_model: cols[15]?.trim() ?? '',
      pcs_kw: cols[16]?.trim() ?? '',
      pcs_count: parsePcsCount(cols[17]?.trim() ?? ''),
      pcs_manufacturer: cols[18]?.trim() ?? '',
      pcs_model: cols[19]?.trim() ?? '',
      // 追加フィールド（案件詳細）
      site_postal_code: cols[8]?.trim() ?? '',
      meter_reading_day: cols[26]?.trim() ?? '',
      monitoring_id: cols[28]?.trim() ?? '',
      monitoring_pw: cols[29]?.trim() ?? '',
      has_4g_str: cols[30]?.trim() ?? '',
      local_association: cols[33]?.trim() ?? '',
      old_owner: cols[34]?.trim() ?? '',
      // 契約日
      sale_contract_date: cols[45]?.trim() ?? '',
      equipment_contract_date: cols[46]?.trim() ?? '',
      land_contract_date: cols[47]?.trim() ?? '',
      maintenance_contract_date: cols[48]?.trim() ?? '',
      // 販売経路
      sales_to_neosys: cols[50]?.trim() ?? '',
      neosys_to_referrer: cols[51]?.trim() ?? '',
      maintenance_contractor: cols[52]?.trim() ?? '',
      // 請求フィールド
      billing_method: cols[53]?.trim() ?? '',
      billing_due_day: cols[54]?.trim() ?? '',
      billing_amount_ex: cleanNumStr(cols[55]?.trim() ?? ''),
      billing_amount_inc: cleanNumStr(cols[56]?.trim() ?? ''),
      annual_maintenance_ex: cleanNumStr(cols[57]?.trim() ?? ''),
      annual_maintenance_inc: cleanNumStr(cols[58]?.trim() ?? ''),
      land_cost_monthly: cleanNumStr(cols[59]?.trim() ?? ''),
      insurance_fee: cleanNumStr(cols[60]?.trim() ?? ''),
      other_fee: cleanNumStr(cols[61]?.trim() ?? ''),
      transfer_fee: cleanNumStr(cols[62]?.trim() ?? ''),
      // col63=契約備考, col75=保守の備考 → 両方あれば改行で連結
      contract_notes: [cols[63]?.trim(), cols[75]?.trim()].filter(Boolean).join('\n'),
      maintenance_start_date: cols[70]?.trim() ?? '',
      subcontractor: cols[71]?.trim() ?? '',
      subcontract_fee_ex: cleanNumStr(cols[72]?.trim() ?? ''),
      subcontract_fee_inc: cleanNumStr(cols[73]?.trim() ?? ''),
      subcontract_start_date: cols[74]?.trim() ?? '',
    }

    rows.push(row)
  }

  return { rows, errors }
}

// ── テンプレート形式パーサー ───────────────────────────────────────────────────

function parseCsv(text: string): { rows: CsvImportRow[]; errors: string[] } {
  const allRows = parseCsvToRows(text.replace(/^\uFEFF/, '')).filter(r => r.some(c => c.trim() !== ''))
  if (allRows.length < 2) return { rows: [], errors: ['データが空です（ヘッダー行 + 1行以上必要）'] }

  const headers = allRows[0].map(h => h.trim())
  const errors: string[] = []
  const rows: CsvImportRow[] = []

  for (let i = 1; i < allRows.length; i++) {
    const values = allRows[i]
    const obj: Partial<CsvImportRow> = {}

    headers.forEach((h, idx) => {
      const key = LABEL_TO_KEY[h]
      if (key) obj[key] = (values[idx] ?? '').trim()
    })

    const row = obj as CsvImportRow
    rows.push(row)
  }

  return { rows, errors }
}

/**
 * CSV テキスト全体を一括パースし、行×列の2D配列を返す。
 * Excel の「セル内改行」（Shift+Enter でクォート囲みになる）を正しく処理する。
 */
function parseCsvToRows(text: string): string[][] {
  const result: string[][] = []
  let row: string[] = []
  let cur = ''
  let inQuote = false
  let fieldStart = true  // フィールドの先頭かどうか

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]

    if (ch === '"') {
      if (fieldStart && !inQuote) {
        // フィールド先頭の " → クォート開始（先頭空白は捨てる）
        inQuote = true
        cur = ''
        fieldStart = false
      } else if (inQuote && text[i + 1] === '"') {
        // クォート内の "" → エスケープされた "
        cur += '"'; i++
      } else if (inQuote) {
        // クォート内の単独 " → クォート終了
        inQuote = false
      } else {
        // フィールド途中の " → そのまま文字として追加
        cur += ch
        fieldStart = false
      }
    } else if (ch === ',' && !inQuote) {
      row.push(cur); cur = ''
      fieldStart = true
    } else if (ch === '\r' && !inQuote) {
      if (text[i + 1] === '\n') i++ // \r\n → skip \r
      row.push(cur); cur = ''
      result.push(row); row = []
      fieldStart = true
    } else if (ch === '\n' && !inQuote) {
      row.push(cur); cur = ''
      result.push(row); row = []
      fieldStart = true
    } else {
      // 空白はfieldStartを維持しない（フィールド先頭の空白後の"は文字扱い）
      if (ch !== ' ' && ch !== '\t') fieldStart = false
      cur += ch
    }
  }

  // 末尾の行
  if (cur || row.length > 0) {
    row.push(cur)
    result.push(row)
  }

  return result
}

function downloadTemplate() {
  const header = CSV_COLUMNS.map(c => c.label).join(',')
  const example = CSV_COLUMNS.map(c => {
    if (c.key === 'customer_name') return '田中 太郎'
    if (c.key === 'project_name') return '○○市 太陽光案件'
    if (c.key === 'fit_period') return '20'
    if (c.key === 'handover_date') return '2024/04/01'
    if (c.key === 'fit_end_date') return '2044/04/01'
    if (c.key === 'sales_price') return '15000000'
    if (c.key === 'panel_kw') return '49.5'
    if (c.key === 'panel_count') return '132'
    if (c.key === 'pcs_kw') return '49.5'
    if (c.key === 'pcs_count') return '2'
    return ''
  }).join(',')

  // BOM付きUTF-8（Excelで文字化けしないよう）
  const bom = '\uFEFF'
  const csv = bom + header + '\n' + example + '\n'
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'ageful_import_template.csv'
  a.click()
  URL.revokeObjectURL(url)
}

// ── エンコーディング自動検出（UTF-8 → Shift-JIS フォールバック）───────────────

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reject
    reader.onload = ev => {
      const buf = ev.target?.result as ArrayBuffer
      // UTF-8 BOM付きはそのまま
      const bytes = new Uint8Array(buf)
      if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
        resolve(new TextDecoder('utf-8').decode(buf))
        return
      }
      // UTF-8 (fatal) で試みる
      try {
        resolve(new TextDecoder('utf-8', { fatal: true }).decode(buf))
      } catch {
        // Shift-JIS にフォールバック
        try {
          resolve(new TextDecoder('shift-jis').decode(buf))
        } catch (e) {
          reject(e)
        }
      }
    }
    reader.readAsArrayBuffer(file)
  })
}

// ── 請求CSV検出・パーサー ────────────────────────────────────────────────────

function detectBillingFormat(text: string): boolean {
  const rows = parseCsvToRows(text.replace(/^\uFEFF/, '')).slice(0, 5)
  for (const cols of rows) {
    const head = cols.map(c => c.trim().replace(/\n/g, ''))
    if (head[0] === '事業主' && head[1] === '案件名') return true
  }
  return false
}

function parseBillingCsv(text: string): { rows: BillingImportRow[]; errors: string[] } {
  const allRows = parseCsvToRows(text.replace(/^\uFEFF/, ''))
  const errors: string[] = []
  const rows: BillingImportRow[] = []

  // メインセクションと第2セクションを処理
  let dataStart = -1
  for (let i = 0; i < Math.min(allRows.length, 5); i++) {
    const h = allRows[i].map(c => c.trim().replace(/\n/g, ''))
    if (h[0] === '事業主' && h[1] === '案件名') {
      dataStart = i + 1
      break
    }
  }
  if (dataStart < 0) return { rows: [], errors: ['請求CSVのヘッダーが見つかりません'] }

  // 空行をスキップ（ヘッダー直後の空行）
  while (dataStart < allRows.length && allRows[dataStart].every(c => c.trim() === '')) {
    dataStart++
  }

  for (let i = dataStart; i < allRows.length; i++) {
    const cols = allRows[i].map(c => c.trim() === 'ー' ? '' : c.trim())
    // 空行スキップ
    if (cols.every(c => c === '')) continue
    // 第2セクションのヘッダー行スキップ
    if (cols[0] === '事業主' && cols[1] === '案件名') continue
    // 案件名が空ならスキップ
    if (!cols[1]) continue
    // 合計行スキップ（col0が空でcol7に大きな数値）
    if (!cols[0] && !cols[1]) continue

    // 年度データ構築
    const years: BillingImportRow['years'] = []

    // 2026: col13=入金日, col14=請求日, col15=保守記録
    if (cols[13] || cols[14] || cols[15]) {
      years.push({ year: 2026, received_date: cols[13] ?? '', billing_date: cols[14] ?? '', maintenance_record: cols[15] ?? '', escort_record: '' })
    }
    // 2025: col23=入金日, col24=請求日, col25=保守記録
    if (cols[23] || cols[24] || cols[25]) {
      years.push({ year: 2025, received_date: cols[23] ?? '', billing_date: cols[24] ?? '', maintenance_record: cols[25] ?? '', escort_record: '' })
    }
    // 2024: col27=入金日, col28=請求日, col26=保守記録2024, col29=駆付記録
    if (cols[27] || cols[28] || cols[26] || cols[29]) {
      years.push({ year: 2024, received_date: cols[27] ?? '', billing_date: cols[28] ?? '', maintenance_record: cols[26] ?? '', escort_record: cols[29] ?? '' })
    }
    // 2023: col31=入金日, col32=請求日, col34=保守記録, col33=駆付記録
    if (cols[31] || cols[32] || cols[34] || cols[33]) {
      years.push({ year: 2023, received_date: cols[31] ?? '', billing_date: cols[32] ?? '', maintenance_record: cols[34] ?? '', escort_record: cols[33] ?? '' })
    }

    rows.push({
      customer_name: cols[0] ?? '',
      project_name: cols[1] ?? '',
      billing_method: cols[2] ?? '',
      billing_due_day: cols[3] ?? '',
      billing_amount_ex: cols[4] ?? '',
      billing_amount_inc: cols[5] ?? '',
      annual_maintenance_ex: cols[6] ?? '',
      annual_maintenance_inc: cols[7] ?? '',
      land_cost_monthly: cols[8] ?? '',
      transfer_fee: cols[9] ?? '',
      insurance_fee: cols[10] ?? '',
      work_fee: cols[11] ?? '',
      notes: cols[12] ?? '',
      maintenance_start: cols[16] ?? '',
      subcontractor: cols[18] ?? '',
      subcontract_fee_ex: cols[19] ?? '',
      subcontract_fee_inc: cols[20] ?? '',
      subcontract_billing_day: cols[21] ?? '',
      subcontract_start_date: cols[22] ?? '',
      auto_recovery: cols[35] ?? '',
      years,
    })
  }

  return { rows, errors }
}

type ImportState = 'idle' | 'preview' | 'importing' | 'done'

type FormatType = 'template' | 'legacy' | 'zentai'

function parseAuto(text: string): { rows: CsvImportRow[]; errors: string[]; isLegacy: boolean; format: FormatType } {
  if (detectZentaiFormat(text)) {
    const result = parseZentaiCsv(text)
    return { ...result, isLegacy: false, format: 'zentai' }
  }
  const isLegacy = detectLegacyFormat(text)
  const result = isLegacy ? parseLegacyCsv(text) : parseCsv(text)
  return { ...result, isLegacy, format: isLegacy ? 'legacy' : 'template' }
}

type ImportMode = 'project' | 'billing'

/** CSV用エスケープ。オブジェクト/配列はJSON文字列化して1セルに収める */
function csvEscape(v: unknown): string {
  if (v == null) return ''
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function buildCsv(fields: ExportFieldDef[], rows: Record<string, unknown>[]): string {
  const header = fields.map(f => csvEscape(f.label)).join(',')
  const body = rows.map(r => fields.map(f => csvEscape(r[f.key])).join(',')).join('\n')
  return header + '\n' + body
}

/**
 * 顧客・発電所・契約の選択項目を「1発電所=1行」に結合したCSVを生成する。
 * 顧客は project.customer_id、契約は contract.project_id で結合（いずれも発電所に対し1件）。
 * 列名は種別が分かるよう顧客/契約側に接頭辞を付ける。
 */
function buildJoinedCsv(
  tables: Record<string, Record<string, unknown>[]>,
  fieldSel: Record<string, Record<string, boolean>>,
): string {
  const customersById = new Map((tables.customers ?? []).map(c => [c.id as number, c]))
  const contractsByProject = new Map((tables.contracts ?? []).map(c => [c.project_id as number, c]))
  const defOf = (key: string) => EXPORT_FIELD_DEFS.find(t => t.key === key)?.fields ?? []
  const projFields = defOf('projects').filter(f => fieldSel.projects?.[f.key])
  const custFields = defOf('customers').filter(f => fieldSel.customers?.[f.key])
  const conFields = defOf('contracts').filter(f => fieldSel.contracts?.[f.key])
  if (projFields.length + custFields.length + conFields.length === 0) return ''

  const header = [
    ...projFields.map(f => f.label),
    ...custFields.map(f => `顧客: ${f.label}`),
    ...conFields.map(f => `契約: ${f.label}`),
  ]
  const lines = (tables.projects ?? []).map(p => {
    const cust = customersById.get(p.customer_id as number) ?? {}
    const con = contractsByProject.get(p.id as number) ?? {}
    return [
      ...projFields.map(f => p[f.key]),
      ...custFields.map(f => cust[f.key]),
      ...conFields.map(f => con[f.key]),
    ]
  })
  return [header, ...lines].map(cols => cols.map(csvEscape).join(',')).join('\n')
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** 一部選択のとき indeterminate（－）表示になるチェックボックス */
function TriCheckbox({ checked, indeterminate, onChange }: { checked: boolean; indeterminate: boolean; onChange: (v: boolean) => void }) {
  return (
    <input
      type="checkbox"
      checked={checked}
      ref={el => { if (el) el.indeterminate = indeterminate }}
      onChange={e => onChange(e.target.checked)}
    />
  )
}

export function CsvImport({ onReload }: Props) {
  const fileRef = useRef<HTMLInputElement>(null)
  const restoreFileRef = useRef<HTMLInputElement>(null)
  const toast = useToast()
  const [state, setState] = useState<ImportState>('idle')
  const [importMode, setImportMode] = useState<ImportMode>('project')
  // 案件インポート用
  const [rows, setRows] = useState<CsvImportRow[]>([])
  // 請求インポート用
  const [billingRows, setBillingRows] = useState<BillingImportRow[]>([])
  const [parseErrors, setParseErrors] = useState<string[]>([])
  const [importResult, setImportResult] = useState<{ success: number; failed: number; skipped?: number; errors: string[] } | null>(null)
  const [csvFormat, setCsvFormat] = useState<FormatType>('template')
  // エクスポート・復元
  const [exporting, setExporting] = useState(false)
  // エクスポート形式と項目選択（データ種別→項目→boolean。デフォルト全選択）
  const [exportFormat, setExportFormat] = useState<'json' | 'csv'>('json')
  // 含めるデータ（種別→項目→boolean。デフォルト全選択）
  const [fieldSel, setFieldSel] = useState<Record<string, Record<string, boolean>>>(
    () => Object.fromEntries(EXPORT_FIELD_DEFS.map(t => [t.key, Object.fromEntries(t.fields.map(f => [f.key, true]))]))
  )
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({})
  const [fieldSearch, setFieldSearch] = useState('')
  // CSV出力時、顧客・発電所・契約を「発電所ごと1行」に結合するか
  const [csvJoin, setCsvJoin] = useState(false)

  const hasAnySelection = EXPORT_FIELD_DEFS.some(t => t.fields.some(f => fieldSel[t.key]?.[f.key]))

  function setTableAll(tableKey: string, v: boolean) {
    const def = EXPORT_FIELD_DEFS.find(t => t.key === tableKey)
    if (!def) return
    setFieldSel(prev => ({ ...prev, [tableKey]: Object.fromEntries(def.fields.map(f => [f.key, v])) }))
  }
  const [restoreProgress, setRestoreProgress] = useState('')
  const [restorePreview, setRestorePreview] = useState<ExportData | null>(null)

  function processFile(file: File) {
    readFileAsText(file).then(text => {
      // 請求CSV自動検出
      if (detectBillingFormat(text)) {
        const { rows: parsed, errors } = parseBillingCsv(text)
        setBillingRows(parsed)
        setRows([])
        setParseErrors(errors)
        setImportMode('billing')
        setState('preview')
        return
      }
      const { rows: parsed, errors, format } = parseAuto(text)
      setRows(parsed)
      setBillingRows([])
      setParseErrors(errors)
      setCsvFormat(format)
      setImportMode('project')
      setState('preview')
    }).catch(err => {
      setParseErrors([`ファイルの読み込みに失敗しました: ${String(err)}`])
      setState('preview')
    })
  }

  function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    processFile(file)
    e.target.value = ''
  }

  async function handleImport() {
    if (importMode === 'billing') {
      toast('請求CSVの取り込みは現在停止中です。内容の確認のみ利用できます。')
      return
    }
    if (rows.length === 0) return
    setState('importing')
    try {
      const result = await bulkImportProjects(rows)
      setImportResult(result)
      setState('done')
      onReload()
    } catch (error) {
      toast(`インポートに失敗しました: ${String(error)}`)
      setState('preview')
    }
  }

  function reset() {
    setRows([])
    setBillingRows([])
    setParseErrors([])
    setImportResult(null)
    setCsvFormat('template')
    setImportMode('project')
    setState('idle')
  }

  /** 金額確認CSV（発電所×費目、合計行つき）をダウンロード */
  async function handleExportKingaku() {
    setExporting(true)
    try {
      const data = await exportAllData()
      const tables = data as unknown as Record<string, Record<string, unknown>[]>
      const csv = buildKingakuCsv(tables)
      const date = new Date().toISOString().slice(0, 10)
      downloadBlob(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }), `ageful_金額確認_${date}.csv`)
    } catch (e) {
      alert(`エクスポートに失敗しました: ${String(e)}`)
    } finally {
      setExporting(false)
    }
  }

  async function handleSalesExport() {
    setExporting(true)
    try {
      const file = crmExclusions(await exportAllData())
      const missing = file.records.filter(r => !r.equipmentId).length
      downloadBlob(new Blob([JSON.stringify(file)], { type: 'application/json' }),
        `ageful_crm_exclusions_${file.exportedAt.replace(/[:.]/g, '-')}.json`)
      toast(`営業除外用の発電所${file.records.length}件を出力しました。設備IDの確認が必要なものは${missing}件です。`)
    } catch (e) {
      alert(`営業除外用の出力に失敗しました。${String(e)}`)
    } finally {
      setExporting(false)
    }
  }

  async function handleFullRuntimeBackup() {
    setExporting(true)
    try {
      const data=await exportAllData()
      if(data.version!==2)throw Error('新しい請求記録を含むバックアップを確認できません')
      downloadBlob(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),`ageful_application_full_${new Date().toISOString().slice(0,10)}.json`)
    }catch(e){alert(`バックアップの取得に失敗しました: ${String(e)}`)}finally{setExporting(false)}
  }

  async function handleUnitCsv(){setExporting(true);try{
    const raw=await exportAllData();const data=raw as unknown as Record<string,Record<string,unknown>[]>;
    if(raw.version!==2||!Array.isArray(data.billing_units))throw Error('新しい請求記録を取得できません');
    const customers=new Map(data.customers.map(c=>[c.id,customerDisplayName({name:String(c.name??''),company_name:c.company_name as string|null,is_corporate:c.is_corporate as boolean|undefined})])),projects=new Map(data.projects.map(p=>[p.id,String(p.project_name??p.plant_name??p.id)]));
    downloadBillingUnitCsv(buildBillingUnitCsv(data.billing_units.map(billingUnitFromStorage),id=>customers.get(id)??`顧客ID ${id}（名称要確認）`,id=>projects.get(id)??`発電所ID ${id}`));
  }catch(e){alert(`各回CSVを出力できません: ${String(e)}`)}finally{setExporting(false)}}

  async function handleExport() {
    setExporting(true)
    try {
      const data = await exportAllData()
      const tables = data as unknown as Record<string, Record<string, unknown>[]>
      const date = new Date().toISOString().slice(0, 10)

      if (exportFormat === 'csv') {
        if(billingRuntimeEnabled&&Object.values(fieldSel.annual_records??{}).some(Boolean))throw Error('この旧形式の「請求記録」CSVには、切替後の各回の請求・入金を出せません。「請求記録」の選択を外すか、全アプリデータのJSONを使用してください。古い記録だけの請求CSVは出力しません。')
        // 選択した種別・項目を1ファイルにまとめる。種別ごとに見出し行＋表を積み上げ、間に空行を入れる
        const sections: string[] = []
        // 結合モード: 顧客・発電所・契約を発電所ごと1行に統合して先頭に置く
        const joinKeys = ['customers', 'projects', 'contracts']
        if (csvJoin) {
          const joined = buildJoinedCsv(tables, fieldSel)
          if (joined) sections.push('■ 発電所一覧（顧客・契約と結合）\n' + joined)
        }
        for (const t of EXPORT_FIELD_DEFS) {
          if (csvJoin && joinKeys.includes(t.key)) continue // 結合モードでは3種は上でまとめて出力済み
          const fields = t.fields.filter(f => fieldSel[t.key]?.[f.key])
          if (fields.length === 0) continue
          sections.push(`■ ${t.label}\n` + buildCsv(fields, tables[t.key] ?? []))
        }
        const combined = sections.join('\n\n')
        downloadBlob(new Blob(['\uFEFF' + combined], { type: 'text/csv;charset=utf-8' }), `ageful_export_${date}.csv`)
      } else {
        const json = JSON.stringify(selectedJson(data, fieldSel), null, 2)
        downloadBlob(new Blob([json], { type: 'application/json' }), `ageful_selected_${date}.json`)
      }
    } catch (e) {
      alert(`エクスポートに失敗しました: ${String(e)}`)
    } finally {
      setExporting(false)
    }
  }

  function handleRestoreFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      try {
        const data = JSON.parse(ev.target?.result as string) as ExportData
        if (data.version !== 1 || !data.customers || !data.projects) {
          alert('不正なバックアップファイルです')
          return
        }
        setRestorePreview(data)
      } catch {
        alert('JSONの解析に失敗しました')
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  async function handleRestore() {
    if (!restorePreview) return
    setState('importing')
    setRestoreProgress('復元を開始...')
    try {
      const result = await restoreAllData(restorePreview, setRestoreProgress)
      setImportResult({
        success: restorePreview.customers.length + restorePreview.projects.length
          + restorePreview.contracts.length + restorePreview.annual_records.length
          + restorePreview.maintenance_responses.length + restorePreview.periodic_maintenance.length
          + restorePreview.prospects.length - result.errors.length,
        failed: result.errors.length,
        errors: result.errors,
      })
      setRestorePreview(null)
      setState('done')
      onReload()
    } catch (error) {
      setImportResult({ success: 0, failed: 1, errors: [error instanceof Error ? error.message : String(error)] })
      setState('done')
    } finally {
      setRestoreProgress('')
    }
  }

  const totalRows = importMode === 'billing' ? billingRows.length : rows.length

  return (
    <div>
      {/* テンプレートDL + ファイル選択 */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button className="btn btn-sub" onClick={downloadTemplate}>
            📥 CSVテンプレートをダウンロード
          </button>
          <span style={{ color: '#64748b', fontSize: 13 }}>
            案件CSVまたは請求CSVを選択してください。形式は自動検出されます。
          </span>
        </div>
      </div>

      {billingRuntimeEnabled && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>ハガキの営業除外</h3>
          <p style={{ margin: '0 0 10px', fontSize: 13 }}>
            保管済みを除く全発電所の発電所ID・設備ID・営業状況を出力します。顧客名・住所・請求情報は含みません。
            ハガキアプリでこのファイルを取り込み、設備IDがない発電所は個別に確認してください。
          </p>
          <button type="button" className="btn btn-main" disabled={exporting} onClick={handleSalesExport}>
            営業除外用JSONをダウンロード
          </button>
        </div>
      )}

      {/* データ移行セクション */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 14 }}>📦 データ移行（エクスポート / 復元）</div>
        <div style={{ fontSize: 13, color: '#64748b', marginBottom: 12 }}>
          出力する形式とデータ・項目を選んでエクスポートできます。
        </div>
        {billingRuntimeEnabled&&<div style={{marginBottom:16}}>
          <button className="btn btn-main" disabled={exporting} onClick={handleFullRuntimeBackup}>全アプリデータを保存（新しい請求・所有者変更履歴を含むJSON）</button>
          <button className="btn" disabled={exporting} onClick={handleUnitCsv}>各回の請求CSVをダウンロード</button>
          <p>下の項目選択に関係なく、請求・所有者変更・引継ぎ手続き・管理終了など、アプリの対象データをまとめて取得します。顧客情報を含むため、安全な場所に保管してください。ログイン設定・添付ファイル本体・DB構造は含まれず、Supabase全体の復元用バックアップとは別です。</p>
          <p>下の金額確認CSVは現在の契約条件です。過去の請求実額ではありません。旧形式の請求記録CSVは、切替後の記録が抜けるため使用できません。</p>
        </div>}

        {/* 金額確認CSV（定型・ワンクリック） */}
        <div style={{ marginBottom: 14, padding: '12px 14px', background: '#f0f9ff', borderRadius: 8, borderLeft: '3px solid #0ea5e9' }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>💰 金額確認CSV（発電所 × 費目）</div>
          <div style={{ fontSize: 12, color: '#64748b', marginBottom: 8 }}>
            1行=1発電所で、費目ごと（年次保守料・土地賃料・保険料など）の金額を横並びにした表。
            右端に発電所ごとの年間合計、最下行に費目ごとの合計が入り、Excelでそのまま確認できます。
            費目ごとの自社請求対象・対象外と、対象外の記録額も出力します。全費目の合計は自社の売上実績ではありません。
          </div>
          <button className="btn btn-main btn-sm" onClick={handleExportKingaku} disabled={exporting}>
            {exporting ? '⏳ 作成中...' : '⬇ 金額確認CSVをダウンロード'}
          </button>
        </div>

        {/* 形式選択 */}
        <div style={{ display: 'flex', gap: 16, marginBottom: 10, fontSize: 13 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
            <input type="radio" checked={exportFormat === 'json'} onChange={() => setExportFormat('json')} />
            JSON（選択項目のみ）
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
            <input type="radio" checked={exportFormat === 'csv'} onChange={() => setExportFormat('csv')} />
            CSV（Excel用・1ファイルにまとめて出力）
          </label>
        </div>

        {exportFormat === 'csv' && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13, marginBottom: 10, padding: '8px 10px', background: '#f8fafc', borderRadius: 6 }}>
            <input type="checkbox" checked={csvJoin} onChange={e => setCsvJoin(e.target.checked)} />
            <span>顧客・発電所・契約の項目を「発電所ごと1行」に結合して1つの表にする
              <span style={{ display: 'block', fontSize: 11, color: '#94a3b8', marginTop: 2 }}>選択した各項目が横に並んだ一覧になります。請求記録・保守などは別表として続けて出力します。</span>
            </span>
          </label>
        )}

        {/* 項目検索 */}
        <input
          className="form-input"
          placeholder="🔍 項目名で検索（例: 住所、契約日、パネル）"
          value={fieldSearch}
          onChange={e => setFieldSearch(e.target.value)}
          style={{ marginBottom: 8, width: 300 }}
        />

        {/* データ種別 → 項目 の階層選択（開くと項目単位でチェックできる） */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 10 }}>
          {EXPORT_FIELD_DEFS.map(t => {
            const sel = fieldSel[t.key] ?? {}
            const q = fieldSearch.trim()
            const tableLabelHit = q !== '' && t.label.includes(q)
            const matchedFields = q === '' || tableLabelHit ? t.fields : t.fields.filter(f => f.label.includes(q))
            if (q !== '' && !tableLabelHit && matchedFields.length === 0) return null
            const nSel = t.fields.filter(f => sel[f.key]).length
            const allSel = nSel === t.fields.length
            const isExpanded = q !== '' ? true : !!expandedTables[t.key]
            return (
              <div key={t.key} style={{ border: '1px solid #e2e8f0', borderRadius: 8, overflow: 'hidden' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: '#f8fafc' }}>
                  <TriCheckbox checked={allSel} indeterminate={nSel > 0 && !allSel} onChange={v => setTableAll(t.key, v)} />
                  <span style={{ fontWeight: 600, fontSize: 13 }}>{t.label}</span>
                  <span style={{ fontSize: 11, color: '#94a3b8' }}>{nSel}/{t.fields.length} 項目</span>
                  <button
                    style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', fontSize: 11, color: '#64748b' }}
                    onClick={() => setExpandedTables(prev => ({ ...prev, [t.key]: !isExpanded }))}
                  >
                    {isExpanded ? '▲ 閉じる' : '▼ 項目を選ぶ'}
                  </button>
                </div>
                {isExpanded && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 4, padding: '8px 12px' }}>
                    {matchedFields.map(f => (
                      <label key={f.key} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12.5, cursor: 'pointer' }}>
                        <input type="checkbox" checked={!!sel[f.key]}
                          onChange={e => setFieldSel(prev => ({ ...prev, [t.key]: { ...prev[t.key], [f.key]: e.target.checked } }))} />
                        {f.label}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 10 }}>
          {exportFormat === 'json'
            ? '選択した項目と出力日時・形式の版だけを保存します。全項目を選んでも新しい請求・所有者変更の履歴は含みません。'
            : '※ CSVはExcelでの確認用です。これだけではDBを元通りに復元できません。復元用のバックアップは別途保管してください。'}
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="btn btn-main" onClick={handleExport} disabled={exporting || !hasAnySelection}>
            {exporting ? '⏳ エクスポート中...' : '⬇ 選択した項目をエクスポート'}
          </button>
          <button className="btn btn-sub" onClick={() => restoreFileRef.current?.click()} disabled={hasSupabaseEnv} title={hasSupabaseEnv ? RESTORE_DISABLED_MESSAGE : undefined}>
            {hasSupabaseEnv ? '復元は現在停止中' : '⬆ バックアップから復元'}
          </button>
          <input ref={restoreFileRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleRestoreFile} />
        </div>
        {hasSupabaseEnv && <div style={{ fontSize: 11, color: '#b45309', marginTop: 8 }}>{RESTORE_DISABLED_MESSAGE}</div>}
      </div>

      {/* 復元プレビュー */}
      {restorePreview && (
        <div className="card" style={{ marginBottom: 16, borderLeft: '4px solid #2563eb' }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>復元プレビュー</div>
          <p className="notice">現在の復元は既存データへの取り込みです。変更前の状態へ丸ごと戻す機能ではありません。同名顧客・同年度の別記録がある場合などは、別環境で確認してから実行してください。</p>
          <div style={{ fontSize: 13, color: '#475569', marginBottom: 12 }}>
            エクスポート日時: {new Date(restorePreview.exported_at).toLocaleString('ja-JP')}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 8, marginBottom: 12 }}>
            {[
              { label: '顧客', count: restorePreview.customers.length },
              { label: '案件', count: restorePreview.projects.length },
              { label: '契約', count: restorePreview.contracts.length },
              { label: '年度記録', count: restorePreview.annual_records.length },
              { label: '保守対応', count: restorePreview.maintenance_responses.length },
              { label: '定期保守', count: restorePreview.periodic_maintenance.length },
              { label: '見込み', count: restorePreview.prospects.length },
            ].map(item => (
              <div key={item.label} style={{ background: '#f1f5f9', borderRadius: 6, padding: '8px 12px', textAlign: 'center' }}>
                <div style={{ fontSize: 18, fontWeight: 700, color: '#0f172a' }}>{item.count}</div>
                <div style={{ fontSize: 11, color: '#64748b' }}>{item.label}</div>
              </div>
            ))}
          </div>
          {restoreProgress && (
            <div style={{ fontSize: 13, color: '#2563eb', marginBottom: 8 }}>{restoreProgress}</div>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-main" onClick={handleRestore}>
              復元を実行
            </button>
            <button className="btn btn-sub" onClick={() => setRestorePreview(null)}>
              キャンセル
            </button>
          </div>
        </div>
      )}

      {state === 'idle' && (
        <div
          className="card import-dropzone"
          onClick={() => fileRef.current?.click()}
          onDragOver={e => e.preventDefault()}
          onDrop={e => {
            e.preventDefault()
            const file = e.dataTransfer.files[0]
            if (!file) return
            processFile(file)
          }}
        >
          <div style={{ fontSize: 40, marginBottom: 8 }}>📂</div>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>CSVファイルを選択</div>
          <div style={{ color: '#64748b', fontSize: 13 }}>クリックまたはドラッグ＆ドロップ（案件CSV・請求CSV両対応）</div>
          <input ref={fileRef} type="file" accept=".csv" style={{ display: 'none' }} onChange={handleFile} />
        </div>
      )}

      {state === 'preview' && (
        <>
          {parseErrors.length > 0 && (
            <div className="card" style={{ background: '#fff7ed', borderLeft: '4px solid #ea580c', marginBottom: 12 }}>
              <div style={{ fontWeight: 600, color: '#ea580c', marginBottom: 4 }}>読み込み時の警告</div>
              {parseErrors.map((e, i) => <div key={i} style={{ fontSize: 13, color: '#c2410c' }}>{e}</div>)}
            </div>
          )}

          <div className="card" style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <div>
                <strong>{totalRows} 件</strong>をインポートします
                <span style={{
                  marginLeft: 10, fontSize: 11, padding: '2px 8px', borderRadius: 4, fontWeight: 600,
                  background: importMode === 'billing' ? '#fce7f3' : csvFormat === 'zentai' ? '#dcfce7' : csvFormat === 'legacy' ? '#fef3c7' : '#dbeafe',
                  color: importMode === 'billing' ? '#9d174d' : csvFormat === 'zentai' ? '#166534' : csvFormat === 'legacy' ? '#92400e' : '#1e40af',
                }}>
                  {importMode === 'billing' ? '請求データ → 既存案件に紐付け' : csvFormat === 'zentai' ? '全体シート形式' : csvFormat === 'legacy' ? '既存データ形式' : 'テンプレート形式'}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-sub" onClick={reset}>やり直す</button>
                <button className="btn btn-main" onClick={handleImport} disabled={totalRows === 0 || importMode === 'billing'}>
                  {importMode === 'billing' ? '請求CSVの取り込みは停止中' : `${totalRows}件をインポート`}
                </button>
              </div>
            </div>

            {importMode === 'billing' && (
              <div style={{ background: '#fdf2f8', borderRadius: 8, padding: 10, marginBottom: 12, fontSize: 13, color: '#831843' }}>
                既存の明細・請求・入金記録を保護するため、請求CSVの取り込みは現在停止中です。以下でファイルの内容を確認できますが、保存はされません。
              </div>
            )}

            <div style={{ overflowX: 'auto' }}>
              {importMode === 'billing' ? (
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>事業主</th>
                      <th>案件名</th>
                      <th>請求方法</th>
                      <th>請求金額(税込)</th>
                      <th>年間保守料(税込)</th>
                      <th>委託先</th>
                      <th>年度データ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {billingRows.map((row, i) => (
                      <tr key={i}>
                        <td style={{ color: '#64748b', fontSize: 12 }}>{i + 1}</td>
                        <td>{row.customer_name || '-'}</td>
                        <td><strong>{row.project_name}</strong></td>
                        <td>{row.billing_method || '-'}</td>
                        <td>{row.billing_amount_inc ? `¥${Number(row.billing_amount_inc.replace(/,/g, '')).toLocaleString()}` : '-'}</td>
                        <td>{row.annual_maintenance_inc ? `¥${Number(row.annual_maintenance_inc.replace(/,/g, '')).toLocaleString()}` : '-'}</td>
                        <td>{row.subcontractor || '-'}</td>
                        <td style={{ fontSize: 11, color: '#64748b' }}>
                          {row.years.map(y => y.year).join(', ') || '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>顧客名</th>
                      <th>案件名</th>
                      <th>設置住所</th>
                      <th>{csvFormat === 'template' ? 'FIT満了日' : '需給開始日'}</th>
                      <th>販売価格</th>
                      <th>パネルkW</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, i) => (
                      <tr key={i}>
                        <td style={{ color: '#64748b', fontSize: 12 }}>{i + 1}</td>
                        <td>{row.company_name?.trim()||row.customer_name}{row.company_name?.trim()&&row.customer_name&&row.customer_name!==row.company_name&&<><br /><span>担当者：{row.customer_name}</span></>}</td>
                        <td><strong>{row.project_name}</strong></td>
                        <td>{row.site_address || '-'}</td>
                        <td>{csvFormat === 'template' ? (row.fit_end_date || '-') : (row.power_supply_start_date || '-')}</td>
                        <td>{row.sales_price ? `¥${Number(row.sales_price.replace(/,/g, '')).toLocaleString()}` : '-'}</td>
                        <td>{row.panel_kw ? `${row.panel_kw} kW` : '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </>
      )}

      {state === 'importing' && (
        <div className="card loading-card">インポート中...</div>
      )}

      {state === 'done' && importResult && (
        <div className="card" style={{ textAlign: 'center', padding: 40 }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>
            {importResult.failed === 0 && !importResult.skipped ? '✅' : '⚠️'}
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>
            インポート完了
          </div>
          <div style={{ marginBottom: 16 }}>
            <span style={{ color: '#16a34a', fontWeight: 600 }}>成功: {importResult.success}件</span>
            {(importResult.skipped ?? 0) > 0 && (
              <span style={{ color: '#d97706', fontWeight: 600, marginLeft: 16 }}>スキップ: {importResult.skipped}件</span>
            )}
            {importResult.failed > 0 && (
              <span style={{ color: '#dc2626', fontWeight: 600, marginLeft: 16 }}>失敗: {importResult.failed}件</span>
            )}
          </div>
          {importResult.errors.length > 0 && (
            <div style={{ textAlign: 'left', background: '#fef2f2', borderRadius: 8, padding: 12, marginBottom: 16 }}>
              {importResult.errors.map((e, i) => <div key={i} style={{ fontSize: 13, color: '#dc2626' }}>{e}</div>)}
            </div>
          )}
          <button className="btn btn-main" onClick={reset}>続けてインポートする</button>
        </div>
      )}

      {/* 列の説明 */}
      {state === 'idle' && (
        <div className="card" style={{ marginTop: 16 }}>
          <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 14 }}>CSVの列一覧</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '4px 16px' }}>
            {CSV_COLUMNS.map(c => (
              <div key={c.key} style={{ fontSize: 13, color: c.required ? '#0f172a' : '#64748b' }}>
                {c.required && <span style={{ color: '#dc2626', marginRight: 4 }}>*</span>}
                {c.label}
              </div>
            ))}
          </div>
          <div style={{ marginTop: 8, fontSize: 12, color: '#94a3b8' }}>* 必須項目</div>
        </div>
      )}
    </div>
  )
}
